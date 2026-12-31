/**
 * @fileoverview One-click album imports. Approving a submission (or pressing
 * Import / Retry on Admin → Imports) creates an `import_jobs` row and sends
 * { jobId } to the IMPORT_QUEUE; the queue consumer (src/worker.js) runs
 * processImportJob: Wikipedia tracks and personnel + cover (src/importer/),
 * validation, cover upload to R2, the `albums` row, then the same steps the old
 * "mark imported" flow ran (pending list items become catalogue albums, IndexNow).
 */

import { GENRE_STYLES, normKey } from "../js/config.js";
import { VERIFIED_ORIGINAL_COVERS } from "../js/art.js";
import { invalidateCatalog, upsertAlbumStatement } from "./catalog-db.js";
import { HttpError, json, readJson } from "./http.js";
import { THUMB_SIZE } from "./importer/covers.js";
import { coverContentType, coverKey } from "./importer/image.js";
import { planAlbum, validatePlan } from "./importer/index.js";
import { albumWarnings } from "./importer/validate.js";
import { submitToIndexNow } from "./indexnow.js";

/** Total attempts per job for transient failures (the queue's max_retries is 2). */
export const MAX_ATTEMPTS = 3;
const RETRY_DELAY_SECONDS = 60;
// A job still "running" after this long died with its Worker, so it may be retried.
const STALE_RUNNING_MS = 15 * 60_000;
const RECENT_DONE_MS = 24 * 60 * 60_000;

/**
 * Marks an approved submission imported once its album is in the catalogue: converts
 * list items that referenced it into catalogue albums, refreshes this isolate's
 * catalogue cache and asks search engines to crawl the new album page.
 * @param {object} env
 * @param {{ id: string, album_slug: string }} sub
 * @param {D1PreparedStatement[]} [first] statements run in the same transaction first (the album row)
 * @returns {Promise<number>} IndexNow status (0 when the submission failed)
 */
export async function completeImport(env, sub, first = []) {
  // Other open suggestions of the same album (made before duplicates were merged) close too.
  const full = sub.title ? sub : await env.DB.prepare("SELECT id, title, artist, album_slug FROM album_submissions WHERE id = ?").bind(sub.id).first();
  const key = full?.title ? submissionKey(full.title, full.artist) : null;
  const { results: open } = key
    ? await env.DB.prepare("SELECT id, title, artist FROM album_submissions WHERE status IN ('pending', 'approved') AND id != ?").bind(sub.id).all()
    : { results: [] };
  const twins = (open || []).filter((s) => submissionKey(s.title, s.artist) === key).map((s) => s.id);
  const now = Date.now();
  await env.DB.batch([
    ...first,
    // If a list already has the catalogue album, drop the duplicate pending entry.
    env.DB.prepare(
      `DELETE FROM list_items WHERE submission_id = ? AND list_id IN
         (SELECT list_id FROM list_items WHERE album_slug = ?)`
    ).bind(sub.id, sub.album_slug),
    env.DB.prepare("UPDATE list_items SET album_slug = ?, submission_id = NULL WHERE submission_id = ?").bind(sub.album_slug, sub.id),
    env.DB.prepare("UPDATE album_submissions SET status = 'imported', imported_at = ? WHERE id = ?").bind(now, sub.id),
    ...twins.flatMap((id) => [
      env.DB.prepare(
        `DELETE FROM list_items WHERE submission_id = ? AND list_id IN
           (SELECT list_id FROM list_items WHERE album_slug = ?)`
      ).bind(id, sub.album_slug),
      env.DB.prepare("UPDATE list_items SET album_slug = ?, submission_id = NULL WHERE submission_id = ?").bind(sub.album_slug, id),
      env.DB.prepare("UPDATE album_submissions SET status = 'imported', imported_at = ? WHERE id = ?").bind(now, id),
    ]),
  ]);
  invalidateCatalog();
  return submitToIndexNow([`https://bordawax.com/album/${sub.album_slug}`]);
}

/** Title + artist match key for suggestions ("The Kinks", "the kinks!" and "The  Kinks" match). */
export function submissionKey(title, artist) {
  return `${normKey(title)}|${normKey(artist)}`;
}

export async function activeJob(env, submissionId) {
  return env.DB.prepare(
    "SELECT id, status FROM import_jobs WHERE submission_id = ? AND (status = 'queued' OR (status = 'running' AND updated_at > ?)) ORDER BY id DESC LIMIT 1"
  )
    .bind(submissionId, Date.now() - STALE_RUNNING_MS)
    .first();
}

/**
 * The browser's Apple match from a request body, cleaned for storage: { appleId, artworkUrl,
 * source }, { error } when the lookup failed, null for no match, or undefined when the
 * browser sent none (the importer then searches iTunes itself).
 */
export function cleanApple(apple) {
  if (apple === undefined) return undefined;
  if (apple === null || typeof apple !== "object") return null;
  const str = (v, max) => (typeof v === "string" ? v.slice(0, max) : null);
  if (apple.error) return { error: str(String(apple.error), 200) };
  const appleId = /^\d{5,15}$/.test(String(apple.appleId || "")) ? String(apple.appleId) : null;
  const artworkUrl = str(apple.artworkUrl, 500);
  if (!appleId || !artworkUrl) return null;
  return { appleId, artworkUrl, source: str(apple.source, 200) || "iTunes" };
}

/**
 * Creates an import job for an approved submission and queues it.
 * @param {object} env
 * @param {{ id: string, album_slug: string }} sub
 * @param {string | null} userId admin starting the import
 * @param {object | null} [apple] the browser's Apple match (see cleanApple)
 * @returns {Promise<{ id: number, status: string }>}
 */
export async function startImport(env, sub, userId, apple = undefined) {
  if (!env.IMPORT_QUEUE) throw new HttpError(503, "The import queue isn't configured");
  const now = Date.now();
  // One statement, so two approvals at once (a double click, or Approve and Approve all)
  // can't both queue a job: it inserts nothing if one is already queued or running, or
  // the suggestion is no longer approved.
  const res = await env.DB.prepare(
    `INSERT INTO import_jobs (submission_id, slug, status, attempts, created_by, created_at, updated_at, apple_json)
     SELECT ?, ?, 'queued', 0, ?, ?, ?, ?
      WHERE EXISTS (SELECT 1 FROM album_submissions WHERE id = ? AND status = 'approved')
        AND NOT EXISTS (SELECT 1 FROM import_jobs WHERE submission_id = ? AND (status = 'queued' OR (status = 'running' AND updated_at > ?)))`
  )
    .bind(sub.id, sub.album_slug, userId, now, now, apple === undefined ? null : JSON.stringify(apple), sub.id, sub.id, now - STALE_RUNNING_MS)
    .run();
  if (!res.meta.changes) throw new HttpError(409, "An import is already queued or running for this album");
  const id = res.meta.last_row_id;
  try {
    await env.IMPORT_QUEUE.send({ jobId: id });
  } catch (err) {
    await finishJob(env, id, "failed", `Could not queue the import: ${err?.message || err}`);
    throw new HttpError(503, "Could not queue the import, try again");
  }
  return { id, status: "queued" };
}

async function finishJob(env, id, status, errorText = null, warnings = null) {
  const now = Date.now();
  await env.DB.prepare("UPDATE import_jobs SET status = ?, error = ?, warnings_json = ?, updated_at = ?, finished_at = ? WHERE id = ?")
    .bind(status, errorText, warnings ? JSON.stringify(warnings) : null, now, now, id)
    .run();
}

/** Existing slugs and title + artist keys (including hidden albums and the static covers in js/art.js). */
async function validationCatalog(env) {
  const { results } = await env.DB.prepare("SELECT slug, title, artist FROM albums").all();
  return {
    slugs: new Set(results.map((r) => r.slug)),
    titleKeys: new Set([...results.map((r) => normKey(`${r.title} ${r.artist}`)), ...Object.keys(VERIFIED_ORIGINAL_COVERS)]),
    genres: new Set(Object.keys(GENRE_STYLES)),
  };
}

/**
 * Runs one import job. Deterministic problems (validation errors, unapproved
 * submission) fail the job; transient ones (network, rate limits) put it back in
 * the queue until MAX_ATTEMPTS, then fail it.
 * @param {object} env
 * @param {number} jobId
 * @returns {Promise<"done" | "failed" | "retry" | "skipped">} "retry" means: redeliver the message
 */
export async function processImportJob(env, jobId) {
  const job = await env.DB.prepare("SELECT * FROM import_jobs WHERE id = ?").bind(jobId).first();
  if (!job || job.status === "done" || job.status === "failed") return "skipped";
  const attempts = job.attempts + 1;
  await env.DB.prepare("UPDATE import_jobs SET status = 'running', attempts = ?, updated_at = ? WHERE id = ?")
    .bind(attempts, Date.now(), jobId)
    .run();

  const sub = await env.DB.prepare("SELECT * FROM album_submissions WHERE id = ?").bind(job.submission_id).first();
  if (!sub || sub.status !== "approved" || !sub.album_slug) {
    await finishJob(env, jobId, "failed", sub ? `Submission is ${sub.status}, not approved` : "Submission not found");
    return "failed";
  }

  let plan;
  try {
    const catalog = await validationCatalog(env);
    if (!catalog.slugs.size) {
      // Importing into an empty table would replace the static catalogue with one album.
      await finishJob(env, jobId, "failed", "The albums table is empty: restore a catalogue backup (scripts/restore_catalog.mjs) first");
      return "failed";
    }
    // No stored match (a job queued without one) leaves the importer to search iTunes itself.
    plan = await planAlbum(sub, job.apple_json ? JSON.parse(job.apple_json) : undefined);
    validatePlan(plan, catalog);
  } catch (err) {
    const message = err?.message || String(err);
    if (err?.transient && attempts < MAX_ATTEMPTS) {
      await env.DB.prepare("UPDATE import_jobs SET status = 'queued', error = ?, updated_at = ? WHERE id = ?")
        .bind(`Attempt ${attempts} failed (${message}); retrying`, Date.now(), jobId)
        .run();
      return "retry";
    }
    await finishJob(env, jobId, "failed", err?.transient ? `${message} (gave up after ${attempts} attempts)` : message);
    return "failed";
  }
  if (plan.errors.length) {
    await finishJob(env, jobId, "failed", plan.errors.join("; "), plan.warnings);
    return "failed";
  }

  const { entry, cover } = plan;
  const put = async (image) => {
    const imageKey = await coverKey(image.data, image.ext);
    await env.COVERS.put(imageKey, image.data, {
      httpMetadata: { contentType: coverContentType(image.ext), cacheControl: "public, max-age=31536000, immutable" },
    });
    return imageKey;
  };
  const key = await put(cover);
  // Small covers are their own thumbnail; a missing thumbnail falls back to the full cover.
  const thumbKey = cover.thumb ? await put(cover.thumb) : cover.width && cover.width <= THUMB_SIZE ? key : null;
  // The album row and the submission/list updates commit together.
  const albumRow = upsertAlbumStatement(env, {
    slug: plan.slug,
    ...entry,
    cover: { key, width: cover.width, height: cover.height, source: cover.source, thumbKey },
    details: plan.tracks,
    appleId: plan.apple_id ?? null,
    subgenres: plan.subgenres,
  });
  await completeImport(env, sub, [albumRow]);
  await finishJob(env, jobId, "done", null, plan.warnings);
  console.log(`Imported ${plan.slug} (${plan.tracks.tracks.length} tracks, cover ${cover.source})`);
  return "done";
}

/**
 * Queue consumer: one message ({ jobId }) per import.
 * @param {MessageBatch<{ jobId: number }>} batch
 * @param {object} env
 */
export async function handleImportBatch(batch, env) {
  for (const msg of batch.messages) {
    const result = await processImportJob(env, msg.body?.jobId);
    if (result === "retry") msg.retry({ delaySeconds: RETRY_DELAY_SECONDS });
    else msg.ack();
  }
}

// ---------------------------------------------------------------------------
// Admin API
// ---------------------------------------------------------------------------

function publicJob(row, prefix = "job_") {
  if (!row[`${prefix}id`]) return null;
  return {
    id: row[`${prefix}id`],
    status: row[`${prefix}status`],
    attempts: row[`${prefix}attempts`],
    error: row[`${prefix}error`],
    warnings: row[`${prefix}warnings_json`] ? JSON.parse(row[`${prefix}warnings_json`]) : [],
    createdAt: row[`${prefix}created_at`],
    updatedAt: row[`${prefix}updated_at`],
    finishedAt: row[`${prefix}finished_at`],
  };
}

const JOB_COLUMNS = ["id", "status", "attempts", "error", "warnings_json", "created_at", "updated_at", "finished_at"];

/**
 * GET /api/admin/imports: approved submissions (and ones imported in the last day)
 * with their latest job, plus the most recent jobs.
 */
async function adminImports(request, env, deps) {
  await deps.requireAdmin(request, env);
  const { results } = await env.DB.prepare(
    `SELECT s.id, s.title, s.artist, s.year, s.album_slug, s.genre, s.label, s.status, s.reviewed_at, s.imported_at,
            ${JOB_COLUMNS.map((c) => `j.${c} AS job_${c}`).join(", ")},
            a.slug AS album_row, a.cover_width, a.cover_height, a.apple_id, a.tracks_json, a.personnel_json
       FROM album_submissions s
       LEFT JOIN albums a ON a.slug = s.album_slug AND s.status = 'imported'
       -- The latest job; once imported, the one that did the import (none if the suggestion was
       -- linked to an album already in the catalogue), not a failed earlier or duplicate run.
       LEFT JOIN import_jobs j ON j.id = (SELECT MAX(id) FROM import_jobs
                                           WHERE submission_id = s.id AND (s.status != 'imported' OR status = 'done'))
      WHERE s.status = 'approved' OR (s.status = 'imported' AND s.imported_at > ?)
      ORDER BY s.reviewed_at`
  )
    .bind(Date.now() - RECENT_DONE_MS)
    .all();
  // A failed run that a later run for the same suggestion replaced is history, not a to-do.
  const { results: recent } = await env.DB.prepare(
    `SELECT j.*, s.title, s.artist FROM import_jobs j LEFT JOIN album_submissions s ON s.id = j.submission_id
      WHERE NOT (j.status = 'failed' AND EXISTS (SELECT 1 FROM import_jobs k WHERE k.submission_id = j.submission_id AND k.id > j.id))
      ORDER BY j.id DESC LIMIT 20`
  ).all();
  // Published albums with no Apple Music match (no previews, usually a small Wikipedia cover):
  // fixed from the admin's browser, since Apple refuses requests from our server.
  const { results: noApple } = await env.DB.prepare(
    `SELECT slug, title, artist, year, cover_width, cover_source FROM albums WHERE apple_id IS NULL AND hidden = 0 ORDER BY updated_at DESC LIMIT 100`
  ).all();
  return json({
    queueConfigured: Boolean(env.IMPORT_QUEUE),
    submissions: results.map((r) => ({
      id: r.id,
      title: r.title,
      artist: r.artist,
      year: r.year,
      albumSlug: r.album_slug,
      genre: r.genre,
      label: r.label,
      status: r.status,
      // An imported album's warnings are worked out from the album now, so fixes show at once.
      job: r.album_row && publicJob(r) ? { ...publicJob(r), warnings: albumWarnings(r) } : publicJob(r),
    })),
    recentJobs: recent.map((r) => ({ ...publicJob(r, ""), submissionId: r.submission_id, slug: r.slug, title: r.title, artist: r.artist })),
    noApple: noApple.map((r) => ({ slug: r.slug, title: r.title, artist: r.artist, year: r.year, coverWidth: r.cover_width, coverSource: r.cover_source })),
  });
}

/** POST /api/admin/imports/:submissionId: queue (or retry) the import. Body (optional): { apple }. */
async function adminStartImport(request, env, deps, { submissionId }) {
  const user = await deps.requireAdmin(request, env);
  const sub = await env.DB.prepare("SELECT id, status, album_slug FROM album_submissions WHERE id = ?").bind(submissionId).first();
  if (!sub) throw new HttpError(404, "Submission not found");
  if (sub.status !== "approved" || !sub.album_slug) throw new HttpError(409, `Submission is ${sub.status}, not approved`);
  // The body is optional: older pages (and scripts) start an import with no body at all.
  const body = (request.headers.get("Content-Type") || "").startsWith("application/json") ? await readJson(request, 8 * 1024) : {};
  return json({ job: await startImport(env, sub, user.id, cleanApple(body?.apple)) }, 202);
}

/**
 * Import admin routes, in the [method, pattern, handler] shape used by routes.js.
 * @param {{ requireAdmin: Function }} deps
 */
export function importRoutes(deps) {
  return [
    ["GET", "/api/admin/imports", (req, env) => adminImports(req, env, deps)],
    ["POST", "/api/admin/imports/:submissionId", (req, env, p) => adminStartImport(req, env, deps, p)],
  ];
}
