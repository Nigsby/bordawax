#!/usr/bin/env node
/**
 * Creates the 250 px cover thumbnails (albums.thumb_key) for albums that don't have one:
 * the albums copied in by scripts/migrate_catalog.mjs and any imported before thumbnails
 * existed (new imports fetch their own). Each cover is read from R2, converted with macOS
 * `sips` to a JPEG at most 250 px wide (small PNG covers are still heavy, so every cover
 * gets one), stored under its content-hashed key and recorded on the row.
 *
 *   node scripts/backfill_thumbs.mjs            # local D1 + R2 (wrangler dev state)
 *   node scripts/backfill_thumbs.mjs --remote   # production
 *
 * Safe to re-run: only rows with thumb_key IS NULL are touched, and progress is saved
 * every 20 albums.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { THUMB_SIZE } from "../src/importer/covers.js";
import { coverKey, imageInfo } from "../src/importer/image.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DATABASE = "bordawax";
const BUCKET = "bordawax-covers";
const target = process.argv.includes("--remote") ? "--remote" : "--local";
const work = fs.mkdtempSync(path.join(os.tmpdir(), "bordawax-thumbs-"));

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("close", (code) => (code === 0 ? resolve(out) : reject(new Error(`${cmd} ${args.join(" ")} failed (${code}):\n${out}`))));
  });
}

const d1 = async (command) => {
  const out = await run("npx", ["wrangler", "d1", "execute", DATABASE, target, "--json", "--command", command]);
  return JSON.parse(out.slice(out.indexOf("[")))[0].results;
};
const sql = (v) => `'${String(v).replace(/'/g, "''")}'`;

const rows = await d1("SELECT slug, cover_key, cover_width FROM albums WHERE cover_key IS NOT NULL AND thumb_key IS NULL ORDER BY slug");
console.log(`${rows.length} albums need a thumbnail (${target.slice(2)})`);

// Rows are updated in batches as thumbnails are made, so an interrupted run keeps its progress.
const BATCH = 20;
let pending = [];
const flush = async () => {
  if (!pending.length) return;
  const file = path.join(work, "thumbs.sql");
  fs.writeFileSync(file, `${pending.join("\n")}\n`);
  await run("npx", ["wrangler", "d1", "execute", DATABASE, target, "--file", file, "--yes"]);
  pending = [];
};

let made = 0;
const failed = [];
for (const { slug, cover_key: key, cover_width: width } of rows) {
  try {
    const original = path.join(work, path.basename(key));
    const resized = path.join(work, `${slug}-thumb.jpg`);
    await run("npx", ["wrangler", "r2", "object", "get", `${BUCKET}/${key}`, "--file", original, target]);
    const resize = width && width <= THUMB_SIZE ? [] : ["-Z", String(THUMB_SIZE)]; // never upscale
    await run("sips", ["-s", "format", "jpeg", "-s", "formatOptions", "82", ...resize, original, "--out", resized]);
    const data = new Uint8Array(fs.readFileSync(resized));
    if (!imageInfo(data).ext) throw new Error("sips produced an unreadable thumbnail");
    const thumbKey = await coverKey(data, ".jpg");
    await run("npx", ["wrangler", "r2", "object", "put", `${BUCKET}/${thumbKey}`, "--file", resized, "--content-type", "image/jpeg", target]);
    pending.push(`UPDATE albums SET thumb_key = ${sql(thumbKey)} WHERE slug = ${sql(slug)} AND thumb_key IS NULL;`);
    made++;
  } catch (err) {
    // One bad cover or a network blip shouldn't stop the rest; re-run to retry these.
    failed.push(slug);
    console.error(`${slug}: ${String(err?.message || err).split("\n")[0]}`);
  }
  if (pending.length >= BATCH) {
    await flush();
    console.log(`  ${made} thumbnails made`);
  }
}
await flush();
console.log(`Done: ${made} thumbnails made.${failed.length ? ` Failed (re-run to retry): ${failed.join(", ")}` : ""}`);
if (failed.length) process.exitCode = 1;
