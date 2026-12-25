#!/usr/bin/env node
/**
 * Copies the static catalogue into D1 and R2: every album in data/albums.json, its
 * track file (data/tracks/<slug>.json) and its cover (assets/covers/...).
 *
 *   node scripts/migrate_catalog.mjs                 # local D1 + local R2 (wrangler dev state)
 *   node scripts/migrate_catalog.mjs --remote        # production D1 + R2 bucket bordawax-covers
 *   node scripts/migrate_catalog.mjs --no-upload     # only write the SQL file
 *   node scripts/migrate_catalog.mjs --no-apply      # write SQL (and upload covers) but don't run it
 *   node scripts/migrate_catalog.mjs --out /tmp/x.sql
 *
 * Covers are stored under content-hashed keys (covers/<sha256-16-hex>.<ext>), so
 * re-running uploads identical objects and the SQL is idempotent
 * (INSERT ... ON CONFLICT(slug) DO UPDATE); albums imported from the admin page
 * are never touched, and `hidden` / `created_at` are preserved on existing rows.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getVerifiedCoverUrl } from "../js/art.js";
import { coverContentType, coverKey, imageInfo } from "../src/importer/image.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BUCKET = "bordawax-covers";
const DATABASE = "bordawax";
// D1 rejects single statements over 100 KB; the largest album row is ~15 KB.
const MAX_STATEMENT_BYTES = 100_000;
// Local R2 (a single SQLite file) fails under concurrent writers, so upload one at a time there.
const UPLOAD_CONCURRENCY = process.argv.includes("--remote") ? 4 : 1;

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name, fallback) => {
  const i = args.indexOf(name);
  return i === -1 ? fallback : args[i + 1];
};
const target = flag("--remote") ? "--remote" : "--local";
const out = option("--out", path.join(os.tmpdir(), `bordawax-catalog${target === "--remote" ? "-remote" : ""}.sql`));

const sql = (v) => (v === null || v === undefined ? "NULL" : typeof v === "number" ? String(v) : `'${String(v).replace(/'/g, "''")}'`);
const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(ROOT, rel), "utf8"));

function run(cmd, cmdArgs) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, cmdArgs, { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", (d) => (output += d));
    child.stderr.on("data", (d) => (output += d));
    child.on("close", (code) => (code === 0 ? resolve(output) : reject(new Error(`${cmd} ${cmdArgs.join(" ")} failed (${code}):\n${output}`))));
  });
}

const albumsDoc = readJson("data/albums.json");
const now = Date.now();
const statements = [];
const uploads = new Map(); // key -> { file, type }
const counts = { albums: 0, withTracks: 0, withPersonnel: 0, covers: 0, missingCovers: [], missingTracks: [] };

for (const [slug, meta] of Object.entries(albumsDoc.albums)) {
  counts.albums++;
  const trackRel = `data/tracks/${slug}.json`;
  const trackDoc = fs.existsSync(path.join(ROOT, trackRel)) ? readJson(trackRel) : null;
  if (!trackDoc) counts.missingTracks.push(slug);
  if (trackDoc?.tracks?.length) counts.withTracks++;
  if (trackDoc?.personnel) counts.withPersonnel++;

  let cover = { key: null, width: null, height: null, source: null };
  const coverRel = getVerifiedCoverUrl(meta).replace(/^\.\//, "");
  if (coverRel && fs.existsSync(path.join(ROOT, coverRel))) {
    const data = new Uint8Array(fs.readFileSync(path.join(ROOT, coverRel)));
    const info = imageInfo(data);
    if (info.ext) {
      const key = await coverKey(data, info.ext);
      uploads.set(key, { file: coverRel, type: coverContentType(info.ext) });
      cover = { key, width: info.width || null, height: info.height || null, source: coverRel };
      counts.covers++;
    }
  }
  if (!cover.key) counts.missingCovers.push(slug);

  const row = {
    slug,
    title: meta.title,
    artist: meta.artist,
    year: Number.isInteger(meta.year) ? meta.year : null,
    genre: meta.genre ?? null,
    label: meta.label ?? null,
    note: meta.note ?? null,
    cover_key: cover.key,
    cover_width: cover.width,
    cover_height: cover.height,
    cover_source: cover.source,
    tracks_json: JSON.stringify(trackDoc?.tracks || []),
    personnel_json: trackDoc?.personnel ? JSON.stringify(trackDoc.personnel) : null,
    track_source: trackDoc?.source ?? null,
    created_at: now,
    updated_at: now,
  };
  const cols = Object.keys(row);
  const updates = cols.filter((c) => c !== "slug" && c !== "created_at").map((c) => `${c} = excluded.${c}`);
  const stmt = `INSERT INTO albums (${cols.join(", ")}) VALUES (${cols.map((c) => sql(row[c])).join(", ")})\n  ON CONFLICT(slug) DO UPDATE SET ${updates.join(", ")};`;
  if (Buffer.byteLength(stmt) > MAX_STATEMENT_BYTES) throw new Error(`${slug}: statement is over D1's 100 KB limit`);
  statements.push(stmt);
}

fs.writeFileSync(out, `-- Generated by scripts/migrate_catalog.mjs from data/albums.json (${albumsDoc.updated})\n${statements.join("\n")}\n`);
console.log(`Wrote ${statements.length} album rows to ${out} (${Math.round(fs.statSync(out).size / 1024)} KB)`);

if (flag("--no-upload")) {
  console.log("Skipped cover uploads (--no-upload).");
} else {
  const queue = [...uploads];
  let done = 0;
  const worker = async () => {
    while (queue.length) {
      const [key, { file, type }] = queue.shift();
      await run("npx", ["wrangler", "r2", "object", "put", `${BUCKET}/${key}`, "--file", file, "--content-type", type, target]);
      done++;
      if (done % 25 === 0 || done === uploads.size) console.log(`Uploaded ${done}/${uploads.size} covers to ${BUCKET} (${target.slice(2)})`);
    }
  };
  await Promise.all(Array.from({ length: UPLOAD_CONCURRENCY }, worker));
}

if (flag("--no-apply")) {
  console.log(`Not applied (--no-apply). Run: npx wrangler d1 execute ${DATABASE} ${target} --file ${out}`);
} else {
  await run("npx", ["wrangler", "d1", "execute", DATABASE, target, "--file", out, "--yes"]);
  console.log(`Applied to D1 ${DATABASE} (${target.slice(2)}).`);
}

console.log(
  `\nSummary: ${counts.albums} albums, ${counts.withTracks} with tracks, ${counts.withPersonnel} with personnel, ` +
    `${counts.covers} covers (${uploads.size} distinct objects)`
);
if (counts.missingCovers.length) console.log(`No cover: ${counts.missingCovers.join(", ")}`);
if (counts.missingTracks.length) console.log(`No track file: ${counts.missingTracks.join(", ")}`);
