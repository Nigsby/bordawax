#!/usr/bin/env node
/**
 * Loads a dump of the live albums table (wrangler d1 execute --json output, as read by
 * scripts/fix_album_data.mjs) into the LOCAL D1 database, so fixes.sql can be tried
 * there first. Upserts slug, title, artist, track_source, tracks_json, personnel_json
 * and updated_at; other columns of existing local rows are kept. Local only: there is
 * deliberately no --remote.
 *
 *   npx wrangler d1 migrations apply bordawax --local
 *   node scripts/load_albums_dump.mjs [dump.json]
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dumpPath = process.argv[2] || "/tmp/bwf/albums-live.json";
const rows = JSON.parse(fs.readFileSync(dumpPath, "utf8"))?.[0]?.results;
if (!Array.isArray(rows)) throw new Error(`${dumpPath}: expected wrangler --json output ([0].results)`);

const sql = (v) => (v === null || v === undefined ? "NULL" : typeof v === "number" ? String(v) : `'${String(v).replace(/'/g, "''")}'`);
const lines = rows.map(
  (r) =>
    "INSERT INTO albums (slug, title, artist, track_source, tracks_json, personnel_json, created_at, updated_at) VALUES (" +
    [r.slug, r.title, r.artist, r.track_source, r.tracks_json ?? "[]", r.personnel_json, r.updated_at, r.updated_at].map(sql).join(", ") +
    ") ON CONFLICT(slug) DO UPDATE SET title = excluded.title, artist = excluded.artist, track_source = excluded.track_source," +
    " tracks_json = excluded.tracks_json, personnel_json = excluded.personnel_json, updated_at = excluded.updated_at;"
);
const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "bordawax-dump-")), "albums.sql");
fs.writeFileSync(file, `${lines.join("\n")}\n`);
const res = spawnSync("npx", ["wrangler", "d1", "execute", "bordawax", "--local", "--file", file], { cwd: ROOT, encoding: "utf8" });
if (res.status !== 0) throw new Error(`wrangler failed:\n${res.stdout}\n${res.stderr}`);
console.log(`loaded ${rows.length} albums from ${dumpPath} into the local D1`);
