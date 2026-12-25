import { test } from "node:test";
import assert from "node:assert/strict";
import { gunzipSync } from "node:zlib";
import { createD1, createR2 } from "./helpers/d1.mjs";

// Nightly catalogue backup to R2 (src/backup.js) and its cron dispatch in src/worker.js.
const { default: worker } = await import("../src/worker.js");
const { BACKUP_CRON, backupCatalog, BACKUP_PREFIX } = await import("../src/backup.js");

async function seededEnv() {
  const DB = createD1();
  const COVERS = createR2();
  const insert = (slug, hidden) =>
    DB.prepare(
      `INSERT INTO albums (slug, title, artist, cover_key, thumb_key, tracks_json, track_source, hidden, created_at, updated_at)
       VALUES (?, ?, 'Artist', 'covers/0123456789abcdef.jpg', NULL, '[]', 'wikipedia', ?, 1, 2)`
    )
      .bind(slug, slug.toUpperCase(), hidden)
      .run();
  await insert("b-album-artist", 0);
  await insert("a-hidden-artist", 1);
  return { DB, COVERS };
}

test("backupCatalog writes every album row, hidden ones included, as gzipped JSON", async () => {
  const env = await seededEnv();
  const r = await backupCatalog(env, new Date("2026-12-25T03:30:00Z"));
  assert.equal(r.key, `${BACKUP_PREFIX}2026-12-25.json.gz`);
  assert.equal(r.albums, 2);
  const stored = env.COVERS.objects.get(r.key);
  assert.equal(stored.httpMetadata.contentEncoding, "gzip");
  const doc = JSON.parse(gunzipSync(stored.data).toString("utf8"));
  assert.equal(doc.exportedAt, "2026-12-25T03:30:00.000Z");
  assert.deepEqual(
    doc.albums.map((a) => [a.slug, a.hidden, a.cover_key]),
    [
      ["a-hidden-artist", 1, "covers/0123456789abcdef.jpg"],
      ["b-album-artist", 0, "covers/0123456789abcdef.jpg"],
    ]
  );
});

test("backupCatalog keeps 30 days of backups and never touches covers", async () => {
  const env = await seededEnv();
  for (const day of ["2026-11-01", "2026-11-25", "2026-11-26", "2026-12-20"]) await env.COVERS.put(`${BACKUP_PREFIX}${day}.json.gz`, new Uint8Array([1]));
  await env.COVERS.put("covers/0123456789abcdef.jpg", new Uint8Array([1]));
  const r = await backupCatalog(env, new Date("2026-12-25T03:30:00Z"));
  // 2026-11-25 is exactly 30 days old and is kept; anything older goes.
  assert.equal(r.deleted, 1);
  assert.deepEqual(
    [...env.COVERS.objects.keys()].sort(),
    [
      "backups/catalog/2026-11-25.json.gz",
      "backups/catalog/2026-11-26.json.gz",
      "backups/catalog/2026-12-20.json.gz",
      "backups/catalog/2026-12-25.json.gz",
      "covers/0123456789abcdef.jpg",
    ]
  );
});

test("the nightly cron runs only the backup; backups aren't served from /media", async () => {
  const env = await seededEnv();
  const waits = [];
  await worker.scheduled({ cron: BACKUP_CRON }, env, { waitUntil: (p) => waits.push(p) });
  await Promise.all(waits);
  assert.equal(waits.length, 1);
  const keys = [...env.COVERS.objects.keys()];
  assert.equal(keys.length, 1);
  assert.ok(keys[0].startsWith(BACKUP_PREFIX));
  const res = await worker.fetch(new Request(`https://bordawax.com/media/${keys[0]}`), env);
  assert.equal(res.status, 404);
});

test("the Worker entry module exports only its handlers (workerd rejects other named exports)", async () => {
  const mod = await import("../src/worker.js");
  assert.deepEqual(Object.keys(mod), ["default"]);
});
