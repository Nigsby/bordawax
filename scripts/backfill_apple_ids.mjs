#!/usr/bin/env node
/**
 * Records albums.apple_id (the iTunes collectionId used for Apple Music track previews) for
 * albums that don't have one, using the importer's strict iTunes album matching
 * (itunesCover in src/importer/covers.js, with its 3 s politeness delay per request).
 *
 *   node scripts/backfill_apple_ids.mjs                 # local D1 (wrangler dev state)
 *   node scripts/backfill_apple_ids.mjs --remote        # production
 *   node scripts/backfill_apple_ids.mjs --limit 15 --dry-run
 *
 * Safe to re-run: only rows with apple_id IS NULL are touched, and matches are written every
 * 20 albums. A report goes to /tmp/bwp/apple-report.md.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { itunesCover } from "../src/importer/covers.js";
import { io } from "../src/importer/wikipedia.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DATABASE = "bordawax";
const REPORT = "/tmp/bwp/apple-report.md";
const args = process.argv.slice(2);
const target = args.includes("--remote") ? "--remote" : "--local";
const dryRun = args.includes("--dry-run");
const limitAt = args.indexOf("--limit");
const limit = limitAt >= 0 ? Number(args[limitAt + 1]) : Infinity;
const work = fs.mkdtempSync(path.join(os.tmpdir(), "bordawax-apple-"));

function run(cmd, cmdArgs) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, cmdArgs, { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("close", (code) => (code === 0 ? resolve(out) : reject(new Error(`${cmd} ${cmdArgs.join(" ")} failed (${code}):\n${out}`))));
  });
}

const d1 = async (command) => {
  const out = await run("npx", ["wrangler", "d1", "execute", DATABASE, target, "--json", "--command", command]);
  return JSON.parse(out.slice(out.indexOf("[")))[0].results;
};

const sql = (v) => `'${String(v).replace(/'/g, "''")}'`;

// iTunes answers 403 as well as 429 when it is rate limiting: back off and retry.
const realFetch = io.fetch;
io.fetch = async (url, init) => {
  for (let attempt = 0; ; attempt++) {
    const res = await realFetch(url, init);
    if ((res.status !== 403 && res.status !== 429) || attempt >= 4) return res;
    const wait = 15_000 * 2 ** attempt;
    console.log(`  iTunes ${res.status}; waiting ${wait / 1000} s`);
    await io.sleep(wait);
  }
};

const rows = (await d1("SELECT slug, title, artist, year FROM albums WHERE apple_id IS NULL ORDER BY slug")).slice(0, limit);
console.log(`${rows.length} albums to match (${target.slice(2)}${dryRun ? ", dry run" : ""})`);

const BATCH = 20;
let pending = [];
const flush = async () => {
  if (!pending.length || dryRun) return void (pending = []);
  const file = path.join(work, "apple.sql");
  fs.writeFileSync(file, `${pending.join("\n")}\n`);
  await run("npx", ["wrangler", "d1", "execute", DATABASE, target, "--file", file, "--yes"]);
  pending = [];
};

const matched = [];
const missed = [];
for (const [i, row] of rows.entries()) {
  try {
    const [, desc, id] = await itunesCover(row.title, row.artist, row.year);
    if (id) {
      matched.push([row, id, desc]);
      pending.push(`UPDATE albums SET apple_id = ${sql(id)} WHERE slug = ${sql(row.slug)} AND apple_id IS NULL;`);
      console.log(`${i + 1}/${rows.length} ${row.slug}: ${id}`);
    } else {
      missed.push([row, "no strict match"]);
      console.log(`${i + 1}/${rows.length} ${row.slug}: no match`);
    }
  } catch (err) {
    missed.push([row, `error: ${err?.message || err}`]);
    console.log(`${i + 1}/${rows.length} ${row.slug}: ${err?.message || err}`);
  }
  if (pending.length >= BATCH) await flush();
}
await flush();

fs.mkdirSync(path.dirname(REPORT), { recursive: true });
fs.writeFileSync(
  REPORT,
  [
    `# Apple Music backfill (${target.slice(2)}${dryRun ? ", dry run" : ""})`,
    "",
    `${matched.length} matched, ${missed.length} not matched, of ${rows.length}.`,
    "",
    "## Matched",
    ...matched.map(([r, id, desc]) => `- ${r.slug}: [${id}](https://music.apple.com/album/${id}) (${desc.replace(/^iTunes: /, "")})`),
    "",
    "## No match",
    ...missed.map(([r, why]) => `- ${r.slug} (${r.title} / ${r.artist}): ${why}`),
    "",
  ].join("\n")
);
console.log(`${matched.length}/${rows.length} matched; report ${REPORT}`);
