#!/usr/bin/env node
/**
 * Restores the `albums` table from a nightly backup (src/backup.js), e.g. after a bad
 * edit or import. Downloads backups/catalog/<date>.json.gz from the R2 bucket and writes
 * SQL that upserts every backed-up row (all columns, hidden flag included). Albums added
 * since the backup are left alone. Writes the SQL only, unless --apply is given.
 *
 *   node scripts/restore_catalog.mjs 2026-12-25                    # local, SQL file only
 *   node scripts/restore_catalog.mjs 2026-12-25 --remote           # production, SQL file only
 *   node scripts/restore_catalog.mjs 2026-12-25 --remote --apply   # production, run it
 *
 * Note a Time Travel bookmark (npx wrangler d1 time-travel info bordawax) before --apply.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DATABASE = "bordawax";
const BUCKET = "bordawax-covers";
const MAX_STATEMENT_BYTES = 100_000;

const args = process.argv.slice(2);
const date = args.find((a) => /^\d{4}-\d{2}-\d{2}$/.test(a));
if (!date) SystemExit("Usage: node scripts/restore_catalog.mjs <YYYY-MM-DD> [--remote] [--apply]");
const target = args.includes("--remote") ? "--remote" : "--local";

function SystemExit(message) {
  console.error(message);
  process.exit(1);
}

function run(cmd, cmdArgs) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, cmdArgs, { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("close", (code) => (code === 0 ? resolve(out) : reject(new Error(`${cmd} ${cmdArgs.join(" ")} failed (${code}):\n${out}`))));
  });
}

const sql = (v) => (v === null || v === undefined ? "NULL" : typeof v === "number" ? String(v) : `'${String(v).replace(/'/g, "''")}'`);

const work = fs.mkdtempSync(path.join(os.tmpdir(), "bordawax-restore-"));
const gz = path.join(work, `${date}.json.gz`);
await run("npx", ["wrangler", "r2", "object", "get", `${BUCKET}/backups/catalog/${date}.json.gz`, "--file", gz, target]);
const raw = fs.readFileSync(gz);
// R2 may hand back the object already decoded (it is stored with Content-Encoding: gzip).
const doc = JSON.parse((raw[0] === 0x1f && raw[1] === 0x8b ? gunzipSync(raw) : raw).toString("utf8"));
if (doc.table !== "albums" || !Array.isArray(doc.albums)) SystemExit(`${gz} is not a catalogue backup`);

const statements = doc.albums.map((row) => {
  const cols = Object.keys(row);
  const updates = cols.filter((c) => c !== "slug").map((c) => `${c} = excluded.${c}`);
  const stmt = `INSERT INTO albums (${cols.join(", ")}) VALUES (${cols.map((c) => sql(row[c])).join(", ")})\n  ON CONFLICT(slug) DO UPDATE SET ${updates.join(", ")};`;
  if (Buffer.byteLength(stmt) > MAX_STATEMENT_BYTES) SystemExit(`${row.slug}: statement is over D1's 100 KB limit`);
  return stmt;
});
const out = path.join(work, `restore-${date}.sql`);
fs.writeFileSync(out, `-- Restore of albums from the ${doc.exportedAt} backup\n${statements.join("\n")}\n`);
console.log(`${doc.albums.length} albums from the backup taken ${doc.exportedAt}; SQL written to ${out}`);

if (args.includes("--apply")) {
  await run("npx", ["wrangler", "d1", "execute", DATABASE, target, "--file", out, "--yes"]);
  console.log(`Applied to D1 ${DATABASE} (${target.slice(2)}).`);
} else {
  console.log(`Not applied. To apply: npx wrangler d1 execute ${DATABASE} ${target} --file ${out}  (or re-run with --apply)`);
}
