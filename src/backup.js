/**
 * @fileoverview Nightly catalogue backup: every `albums` row (hidden ones included) as
 * gzipped JSON in the R2 bucket behind env.COVERS, at backups/catalog/<YYYY-MM-DD>.json.gz.
 * Covers need no copy: their keys are content-hashed and never overwritten. Backups
 * older than RETENTION_DAYS are deleted. Not served publicly (/media only serves covers/).
 * Restore with scripts/restore_catalog.mjs.
 */

/** Nightly cron that runs the backup (must match the second cron in wrangler.jsonc). */
export const BACKUP_CRON = "30 3 * * *";
export const BACKUP_PREFIX = "backups/catalog/";
export const RETENTION_DAYS = 30;

/**
 * Writes today's backup and prunes old ones.
 * @param {{ DB: D1Database, COVERS: R2Bucket }} env
 * @param {Date} [now]
 * @returns {Promise<{ key: string, albums: number, bytes: number, deleted: number }>}
 */
export async function backupCatalog(env, now = new Date()) {
  const { results } = await env.DB.prepare("SELECT * FROM albums ORDER BY slug").all();
  const albums = results || [];
  const json = JSON.stringify({ exportedAt: now.toISOString(), table: "albums", albums });
  const gzipped = await new Response(new Blob([json]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer();
  const key = `${BACKUP_PREFIX}${now.toISOString().slice(0, 10)}.json.gz`;
  await env.COVERS.put(key, gzipped, {
    httpMetadata: { contentType: "application/json", contentEncoding: "gzip" },
    customMetadata: { albums: String(albums.length) },
  });

  // Keys sort by date, so anything before the cutoff key is older than the retention period.
  const cutoff = `${BACKUP_PREFIX}${new Date(now.getTime() - RETENTION_DAYS * 86_400_000).toISOString().slice(0, 10)}`;
  const old = [];
  let cursor;
  do {
    const page = await env.COVERS.list({ prefix: BACKUP_PREFIX, cursor });
    for (const obj of page.objects) if (obj.key < cutoff) old.push(obj.key);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  if (old.length) await env.COVERS.delete(old);

  return { key, albums: albums.length, bytes: gzipped.byteLength, deleted: old.length };
}
