/**
 * @fileoverview Bordawax API routes: account, lists, album submissions, admin
 * review (approving starts an import, see imports.js), the public catalogue, the
 * Community ranking, and album comments (handlers in comments.js).
 */

import { GENRE_STYLES } from "../js/config.js";
import {
  accountDetails,
  changePassword,
  confirmRegistration,
  currentUser,
  deleteAccount,
  devLogin,
  disconnectIdentity,
  finishLogin,
  forgotPassword,
  logout,
  normalizeEmail,
  passwordLogin,
  register,
  resetPassword,
  startLogin,
} from "./auth.js";
import { invalidateCatalog, loadAlbumDetails, loadCatalogPayload } from "./catalog-db.js";
import { commentRoutes } from "./comments.js";
import { buildCommunityRanking, COMMUNITY_DEFAULTS } from "./community.js";
import { HttpError, autoCapitalize, cleanText, error, isSameOrigin, json, randomId, readJson, safeEqual, sha256, slugify } from "./http.js";
import { albumAdminRoutes } from "./album-admin.js";
import { getAlbumPreviews } from "./previews.js";
import { quizRoutes } from "./quiz.js";
import { collectionRoutes } from "./collections.js";
import { activeJob, cleanApple, completeImport, importRoutes, startImport, submissionKey } from "./imports.js";
import { authKeys, rateLimit } from "./ratelimit.js";

const MAX_LISTS_PER_USER = 50;
const MAX_PENDING_SUBMISSIONS_PER_USER = 20;
const VISIBILITIES = new Set(["private", "unlisted", "public"]);
const AUTH_BODY_BYTES = 4 * 1024;

let catalogSlugs = null;
let catalogSlugsFrom = null;

/**
 * Visible album slugs in the catalogue (D1, or data/albums.json while the albums table
 * is empty; cached per isolate for a minute by catalog-db.js).
 * @param {object} env
 * @returns {Promise<Set<string>>}
 */
export async function getCatalog(env) {
  let payload;
  try {
    payload = await loadCatalogPayload(env);
  } catch (_) {
    throw new HttpError(500, "Album catalogue unavailable");
  }
  if (catalogSlugsFrom !== payload) {
    catalogSlugs = new Set(Object.keys(payload.albums));
    catalogSlugsFrom = payload;
  }
  return catalogSlugs;
}

/** Simple path matcher: "/api/lists/:id" -> params or null. */
function match(pattern, path) {
  const p = pattern.split("/");
  const s = path.split("/");
  if (p.length !== s.length) return null;
  const params = {};
  for (let i = 0; i < p.length; i++) {
    if (p[i].startsWith(":")) params[p[i].slice(1)] = decodeURIComponent(s[i]);
    else if (p[i] !== s[i]) return null;
  }
  return params;
}

async function requireUser(request, env) {
  const user = await currentUser(request, env);
  if (!user) throw new HttpError(401, "Sign in required");
  return user;
}

async function requireAdmin(request, env) {
  const user = await requireUser(request, env);
  if (!user.is_admin) throw new HttpError(403, "Admin only");
  return user;
}

/** Bearer token check for the local import script (never accepted from browsers' cookies). */
function requireImportToken(request, env) {
  const header = request.headers.get("Authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!env.ADMIN_IMPORT_TOKEN || !safeEqual(token, env.ADMIN_IMPORT_TOKEN)) {
    throw new HttpError(401, "Invalid import token");
  }
}

/** Loads a list the user owns, or throws 404 (never reveals other users' private lists). */
async function ownedList(env, listId, userId) {
  const list = await env.DB.prepare("SELECT * FROM lists WHERE id = ? AND user_id = ?").bind(listId, userId).first();
  if (!list) throw new HttpError(404, "List not found");
  return list;
}

async function listItems(env, listId) {
  const { results } = await env.DB.prepare(
    `SELECT li.position, li.album_slug, li.submission_id, s.title AS submission_title,
            s.artist AS submission_artist, s.status AS submission_status
       FROM list_items li LEFT JOIN album_submissions s ON s.id = li.submission_id
      WHERE li.list_id = ? ORDER BY li.position`
  )
    .bind(listId)
    .all();
  return results.map((r) =>
    r.album_slug
      ? { position: r.position, album: r.album_slug }
      : {
          position: r.position,
          submission: { id: r.submission_id, title: r.submission_title, artist: r.submission_artist, status: r.submission_status },
        }
  );
}

function publicList(list, items, catalogCount) {
  return {
    id: list.id,
    title: list.title,
    slug: list.slug,
    visibility: list.visibility,
    counted: Boolean(list.is_counted),
    eligible: catalogCount >= COMMUNITY_DEFAULTS.minLength,
    catalogAlbums: catalogCount,
    minLength: COMMUNITY_DEFAULTS.minLength,
    updatedAt: list.updated_at,
    items,
  };
}

async function uniqueListSlug(env, userId, title, excludeId = null) {
  const base = slugify(title).slice(0, 60) || "list";
  let slug = base;
  for (let i = 2; ; i++) {
    const row = await env.DB.prepare("SELECT id FROM lists WHERE user_id = ? AND slug = ?").bind(userId, slug).first();
    if (!row || row.id === excludeId) return slug;
    slug = `${base}-${i}`;
  }
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

async function getMe(request, env) {
  const user = await currentUser(request, env);
  const turnstileSiteKey = env.TURNSTILE_SITE_KEY || null;
  if (!user) return json({ user: null, turnstileSiteKey });
  const details = await accountDetails(env, user.id);
  return json({
    user: {
      handle: user.handle,
      name: user.name,
      avatarUrl: user.avatar_url,
      isAdmin: Boolean(user.is_admin),
      hasPassword: details.hasPassword,
      providers: [...new Set(details.identities.map((i) => i.provider))],
    },
    turnstileSiteKey,
  });
}

// ---------------------------------------------------------------------------
// Email/password sign-in and account management
// ---------------------------------------------------------------------------

async function registerHandler(request, env) {
  const body = await readJson(request, AUTH_BODY_BYTES);
  await rateLimit(env, authKeys("register", request, normalizeEmail(body.email)));
  await verifyTurnstile(env, body.turnstileToken, request.headers.get("CF-Connecting-IP"));
  return register(request, env, body);
}

async function verifyHandler(request, env) {
  const body = await readJson(request, AUTH_BODY_BYTES);
  const tokenKey = typeof body.token === "string" ? await sha256(body.token) : null;
  await rateLimit(env, authKeys("verify", request, tokenKey));
  return confirmRegistration(request, env, body);
}

async function loginHandler(request, env) {
  const body = await readJson(request, AUTH_BODY_BYTES);
  await rateLimit(env, authKeys("login", request, normalizeEmail(body.email)));
  return passwordLogin(request, env, body);
}

async function forgotHandler(request, env) {
  const body = await readJson(request, AUTH_BODY_BYTES);
  await rateLimit(env, authKeys("forgot", request, normalizeEmail(body.email)));
  return forgotPassword(request, env, body);
}

async function resetHandler(request, env) {
  const body = await readJson(request, AUTH_BODY_BYTES);
  const tokenKey = typeof body.token === "string" ? await sha256(body.token) : null;
  await rateLimit(env, authKeys("reset", request, tokenKey));
  return resetPassword(request, env, body);
}

async function getAccount(request, env) {
  const user = await requireUser(request, env);
  return json({ account: { handle: user.handle, name: user.name, ...(await accountDetails(env, user.id)) } });
}

async function changePasswordHandler(request, env) {
  const user = await requireUser(request, env);
  const body = await readJson(request, AUTH_BODY_BYTES);
  await rateLimit(env, authKeys("password", request, user.id));
  return changePassword(request, env, user, body);
}

async function disconnectHandler(request, env, { provider }) {
  const user = await requireUser(request, env);
  return disconnectIdentity(env, user, provider);
}

async function deleteAccountHandler(request, env) {
  const user = await requireUser(request, env);
  return deleteAccount(request, env, user, await readJson(request, AUTH_BODY_BYTES));
}

async function getMyLists(request, env) {
  const user = await requireUser(request, env);
  const { results } = await env.DB.prepare(
    `SELECT l.*, (SELECT COUNT(*) FROM list_items li WHERE li.list_id = l.id AND li.album_slug IS NOT NULL) AS catalog_count,
            (SELECT COUNT(*) FROM list_items li WHERE li.list_id = l.id) AS item_count
       FROM lists l WHERE l.user_id = ? ORDER BY l.is_counted DESC, l.updated_at DESC`
  )
    .bind(user.id)
    .all();
  // Compact items per list (album slug or submission id), so the album modal can show membership.
  const { results: itemRows } = await env.DB.prepare(
    `SELECT li.list_id, li.album_slug, li.submission_id
       FROM list_items li JOIN lists l ON l.id = li.list_id
      WHERE l.user_id = ? ORDER BY li.list_id, li.position`
  )
    .bind(user.id)
    .all();
  const itemsByList = new Map();
  for (const row of itemRows) {
    if (!itemsByList.has(row.list_id)) itemsByList.set(row.list_id, []);
    itemsByList.get(row.list_id).push(row.album_slug ? { album: row.album_slug } : { submission: row.submission_id });
  }
  return json({
    lists: results.map((l) => ({
      id: l.id,
      title: l.title,
      slug: l.slug,
      visibility: l.visibility,
      counted: Boolean(l.is_counted),
      itemCount: l.item_count,
      catalogAlbums: l.catalog_count,
      eligible: l.catalog_count >= COMMUNITY_DEFAULTS.minLength,
      updatedAt: l.updated_at,
      items: itemsByList.get(l.id) || [],
    })),
    minLength: COMMUNITY_DEFAULTS.minLength,
  });
}

async function createList(request, env) {
  const user = await requireUser(request, env);
  const body = await readJson(request);
  const title = cleanText(body.title, 80);
  if (!title) throw new HttpError(400, "Title is required");
  const visibility = VISIBILITIES.has(body.visibility) ? body.visibility : "private";
  const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM lists WHERE user_id = ?").bind(user.id).first();
  if (count.n >= MAX_LISTS_PER_USER) throw new HttpError(409, `You can have up to ${MAX_LISTS_PER_USER} lists`);

  const now = Date.now();
  const list = { id: randomId(), title, slug: await uniqueListSlug(env, user.id, title), visibility, is_counted: 0, updated_at: now };
  await env.DB.prepare(
    "INSERT INTO lists (id, user_id, title, slug, visibility, is_counted, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?)"
  )
    .bind(list.id, user.id, list.title, list.slug, visibility, now, now)
    .run();
  return json({ list: publicList(list, [], 0) }, 201);
}

async function getList(request, env, { id }) {
  const user = await requireUser(request, env);
  const list = await ownedList(env, id, user.id);
  const items = await listItems(env, id);
  return json({ list: publicList(list, items, items.filter((i) => i.album).length) });
}

async function updateList(request, env, { id }) {
  const user = await requireUser(request, env);
  const list = await ownedList(env, id, user.id);
  const body = await readJson(request);
  let title = list.title;
  let slug = list.slug;
  if (body.title !== undefined) {
    title = cleanText(body.title, 80);
    if (!title) throw new HttpError(400, "Title cannot be empty");
    slug = await uniqueListSlug(env, user.id, title, id);
  }
  const visibility = body.visibility !== undefined ? body.visibility : list.visibility;
  if (!VISIBILITIES.has(visibility)) throw new HttpError(400, "Invalid visibility");
  await env.DB.prepare("UPDATE lists SET title = ?, slug = ?, visibility = ?, updated_at = ? WHERE id = ?")
    .bind(title, slug, visibility, Date.now(), id)
    .run();
  return getList(request, env, { id });
}

async function deleteList(request, env, { id }) {
  const user = await requireUser(request, env);
  await ownedList(env, id, user.id);
  await env.DB.prepare("DELETE FROM lists WHERE id = ?").bind(id).run();
  return new Response(null, { status: 204 });
}

/**
 * Replaces a list's items in one go. Body: { items: [{ album: slug } | { submission: id }] }
 * (ordered best first, max 100). Albums must exist in albums.json; submissions must belong
 * to the user (or be already approved/imported) and not be rejected.
 */
async function replaceItems(request, env, { id }) {
  const user = await requireUser(request, env);
  await ownedList(env, id, user.id);
  const body = await readJson(request, 32 * 1024);
  if (!Array.isArray(body.items)) throw new HttpError(400, "items must be an array");
  if (body.items.length > COMMUNITY_DEFAULTS.maxLength) {
    throw new HttpError(400, `A list can hold at most ${COMMUNITY_DEFAULTS.maxLength} albums`);
  }

  const catalog = await getCatalog(env);
  const seenAlbums = new Set();
  const seenSubs = new Set();
  const rows = [];
  for (const [idx, item] of body.items.entries()) {
    if (item && typeof item.album === "string") {
      if (!catalog.has(item.album)) throw new HttpError(400, `Unknown album: ${item.album}`);
      if (seenAlbums.has(item.album)) throw new HttpError(400, `Duplicate album: ${item.album}`);
      seenAlbums.add(item.album);
      rows.push([idx + 1, item.album, null]);
    } else if (item && typeof item.submission === "string") {
      const sub = await env.DB.prepare("SELECT id, submitted_by, status, album_slug FROM album_submissions WHERE id = ?")
        .bind(item.submission)
        .first();
      // Anyone may list a pending suggestion: a second reader suggesting the same album shares it.
      if (!sub || sub.status === "rejected") {
        throw new HttpError(400, "Unknown or unavailable album submission");
      }
      if (sub.status === "imported" && sub.album_slug && catalog.has(sub.album_slug)) {
        if (seenAlbums.has(sub.album_slug)) throw new HttpError(400, `Duplicate album: ${sub.album_slug}`);
        seenAlbums.add(sub.album_slug);
        rows.push([idx + 1, sub.album_slug, null]);
      } else {
        if (seenSubs.has(sub.id)) throw new HttpError(400, "Duplicate album submission");
        seenSubs.add(sub.id);
        rows.push([idx + 1, null, sub.id]);
      }
    } else {
      throw new HttpError(400, "Each item needs an album or submission");
    }
  }

  const stmts = [env.DB.prepare("DELETE FROM list_items WHERE list_id = ?").bind(id)];
  for (const [position, album, submission] of rows) {
    stmts.push(
      env.DB.prepare("INSERT INTO list_items (list_id, position, album_slug, submission_id) VALUES (?, ?, ?, ?)").bind(
        id,
        position,
        album,
        submission
      )
    );
  }
  stmts.push(env.DB.prepare("UPDATE lists SET updated_at = ? WHERE id = ?").bind(Date.now(), id));
  await env.DB.batch(stmts);
  return getList(request, env, { id });
}

/** Marks (or unmarks) a list as the user's one counted list. Body: { counted: boolean } */
async function setCounted(request, env, { id }) {
  const user = await requireUser(request, env);
  await ownedList(env, id, user.id);
  const body = await readJson(request);
  if (body.counted) {
    const row = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM list_items WHERE list_id = ? AND album_slug IS NOT NULL"
    )
      .bind(id)
      .first();
    if (row.n < COMMUNITY_DEFAULTS.minLength) {
      throw new HttpError(
        409,
        `A counted list needs at least ${COMMUNITY_DEFAULTS.minLength} catalogue albums (this one has ${row.n})`
      );
    }
    await env.DB.batch([
      env.DB.prepare("UPDATE lists SET is_counted = 0 WHERE user_id = ? AND is_counted = 1").bind(user.id),
      env.DB.prepare("UPDATE lists SET is_counted = 1, updated_at = ? WHERE id = ?").bind(Date.now(), id),
    ]);
  } else {
    await env.DB.prepare("UPDATE lists SET is_counted = 0, updated_at = ? WHERE id = ?").bind(Date.now(), id).run();
  }
  return getList(request, env, { id });
}

/** Public or unlisted list by owner handle + list slug (private lists are never returned). */
async function getPublicList(request, env, { handle, slug }) {
  const list = await env.DB.prepare(
    `SELECT l.*, u.name AS owner_name, u.handle AS owner_handle
       FROM lists l JOIN users u ON u.id = l.user_id
      WHERE u.handle = ? AND l.slug = ? AND l.visibility IN ('public', 'unlisted')`
  )
    .bind(handle, slug)
    .first();
  if (!list) throw new HttpError(404, "List not found");
  const items = (await listItems(env, list.id)).filter((i) => i.album || i.submission.status !== "pending");
  return json({
    list: { ...publicList(list, items, items.filter((i) => i.album).length), owner: { name: list.owner_name, handle: list.owner_handle } },
  });
}

async function verifyTurnstile(env, token, ip) {
  if (!env.TURNSTILE_SECRET) return; // Not configured yet: skip (enable before going live)
  if (!token) throw new HttpError(400, "Please complete the verification check");
  const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST",
    body: new URLSearchParams({ secret: env.TURNSTILE_SECRET, response: token, remoteip: ip || "" }),
  });
  const result = await res.json().catch(() => ({}));
  if (!result.success) throw new HttpError(400, "Verification failed, please try again");
}

async function createSubmission(request, env) {
  const user = await requireUser(request, env);
  const body = await readJson(request);
  await verifyTurnstile(env, body.turnstileToken, request.headers.get("CF-Connecting-IP"));

  const title = autoCapitalize(cleanText(body.title, 150));
  const artist = autoCapitalize(cleanText(body.artist, 150));
  const year = Number.parseInt(body.year, 10);
  const notes = cleanText(body.notes, 500) || null;
  if (!title || !artist) throw new HttpError(400, "Title and artist are required");
  if (body.year !== undefined && body.year !== "" && (!Number.isInteger(year) || year < 1900 || year > new Date().getUTCFullYear() + 1)) {
    throw new HttpError(400, "Year looks wrong");
  }

  const key = submissionKey(title, artist);
  const { albums } = await loadCatalogPayload(env);
  if (Object.hasOwn(albums, slugify(`${title} ${artist}`)) || Object.values(albums).some((a) => submissionKey(a.title, a.artist) === key)) {
    throw new HttpError(409, "That album is already in the catalogue: search for it above");
  }
  // Someone has already suggested it: share their submission instead of adding another.
  const existing = await openSubmissionFor(env, key);
  if (existing) return json({ submission: publicSubmission(existing), existing: true }, 200);

  const pending = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM album_submissions WHERE submitted_by = ? AND status = 'pending'"
  )
    .bind(user.id)
    .first();
  if (pending.n >= MAX_PENDING_SUBMISSIONS_PER_USER) {
    throw new HttpError(429, "You have too many albums awaiting review");
  }

  const id = randomId();
  await env.DB.prepare(
    "INSERT INTO album_submissions (id, submitted_by, title, artist, year, notes, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)"
  )
    .bind(id, user.id, title, artist, Number.isInteger(year) ? year : null, notes, Date.now())
    .run();
  // Two requests at once (a double click) can both get here: keep the earliest, drop ours.
  const first = await openSubmissionFor(env, key);
  if (first && first.id !== id) {
    await env.DB.prepare("DELETE FROM album_submissions WHERE id = ? AND status = 'pending'").bind(id).run();
    return json({ submission: publicSubmission(first), existing: true }, 200);
  }
  return json({ submission: { id, title, artist, year: Number.isInteger(year) ? year : null, status: "pending" } }, 201);
}

/** The earliest pending or approved submission of an album, or null. */
export async function openSubmissionFor(env, key) {
  const { results } = await env.DB.prepare(
    "SELECT id, title, artist, year, status, created_at FROM album_submissions WHERE status IN ('pending', 'approved') ORDER BY created_at, id"
  ).all();
  return (results || []).find((s) => submissionKey(s.title, s.artist) === key) || null;
}

const publicSubmission = (s) => ({ id: s.id, title: s.title, artist: s.artist, year: s.year ?? null, status: s.status });

async function getMySubmissions(request, env) {
  const user = await requireUser(request, env);
  const { results } = await env.DB.prepare(
    "SELECT id, title, artist, year, status, album_slug, reject_reason, created_at FROM album_submissions WHERE submitted_by = ? ORDER BY created_at DESC"
  )
    .bind(user.id)
    .all();
  return json({ submissions: results });
}

// --- Admin review (signed-in admin) ---

/**
 * GET /api/admin/attention: what's waiting for an admin, for the badge shown after sign-in.
 * Comments count until an admin deletes or restores them (which sets reviewed_at); a new
 * report after that review counts again.
 */
async function adminAttention(request, env) {
  await requireAdmin(request, env);
  const [subs, comments] = await Promise.all([
    env.DB.prepare("SELECT COUNT(*) AS n FROM album_submissions WHERE status = 'pending'").first(),
    env.DB.prepare(
      `SELECT COUNT(*) AS n FROM comments c
        WHERE c.deleted_at IS NULL AND c.report_count > 0
          AND (c.reviewed_at IS NULL OR EXISTS (SELECT 1 FROM comment_reports r WHERE r.comment_id = c.id AND r.created_at > c.reviewed_at))`
    ).first(),
  ]);
  return json({ pendingSubmissions: subs?.n || 0, reportedComments: comments?.n || 0 }, 200, { "Cache-Control": "no-store" });
}

async function adminListSubmissions(request, env) {
  await requireAdmin(request, env);
  const status = new URL(request.url).searchParams.get("status") || "pending";
  const { results } = await env.DB.prepare(
    `SELECT s.*, u.handle AS submitted_by_handle,
            (SELECT COUNT(*) FROM list_items li WHERE li.submission_id = s.id) AS list_count
       FROM album_submissions s JOIN users u ON u.id = s.submitted_by
      WHERE s.status = ? ORDER BY s.created_at`
  )
    .bind(status)
    .all();
  return json({ submissions: results, genres: Object.keys(GENRE_STYLES) });
}

/**
 * Approve with the catalogue details the importer needs, then queue the import.
 * Body: { albumSlug?, genre, label, note }
 */
async function adminApprove(request, env, { id }) {
  const admin = await requireAdmin(request, env);
  const sub = await env.DB.prepare("SELECT * FROM album_submissions WHERE id = ?").bind(id).first();
  if (!sub) throw new HttpError(404, "Submission not found");
  if (sub.status !== "pending" && sub.status !== "approved") throw new HttpError(409, `Submission is already ${sub.status}`);
  const body = await readJson(request);

  const albumSlug = slugify(body.albumSlug || `${sub.title} ${sub.artist}`);
  const genre = cleanText(body.genre, 40);
  const label = cleanText(body.label, 120);
  const note = cleanText(body.note, 400);
  if (!albumSlug) throw new HttpError(400, "Album slug is required");
  if (!GENRE_STYLES[genre]) throw new HttpError(400, `Genre must be one of: ${Object.keys(GENRE_STYLES).join(", ")}`);
  if (!label) throw new HttpError(400, "Label is required");
  if (!note) throw new HttpError(400, "Archive note is required");
  if ((await getCatalog(env)).has(albumSlug)) throw new HttpError(409, `${albumSlug} is already in the catalogue`);

  try {
    await env.DB.prepare(
      "UPDATE album_submissions SET status = 'approved', album_slug = ?, genre = ?, label = ?, note = ?, reviewed_at = ? WHERE id = ?"
    )
      .bind(albumSlug, genre, label, note, Date.now(), id)
      .run();
  } catch (err) {
    if (String(err).includes("UNIQUE")) throw new HttpError(409, `${albumSlug} is already used by another submission`);
    throw err;
  }
  // Start the import straight away (re-approving to fix details while one is queued keeps that job).
  let job = null;
  if (env.IMPORT_QUEUE) {
    try {
      job = await startImport(env, { id, album_slug: albumSlug }, admin.id, cleanApple(body.apple));
    } catch (err) {
      if (!(err instanceof HttpError)) throw err;
    }
  }
  return json({ ok: true, albumSlug, job });
}

/**
 * Fix a suggestion's title, artist or year (a typo would otherwise fail every import).
 * Body: { title, artist, year }. An approved submission's slug follows the new name
 * unless it was set by hand; the next Import / Retry uses the corrected details.
 */
async function adminEditSubmission(request, env, { id }) {
  await requireAdmin(request, env);
  const sub = await env.DB.prepare("SELECT * FROM album_submissions WHERE id = ?").bind(id).first();
  if (!sub) throw new HttpError(404, "Submission not found");
  if (sub.status !== "pending" && sub.status !== "approved") throw new HttpError(409, `Submission is already ${sub.status}`);
  if (await activeJob(env, id)) throw new HttpError(409, "An import is running: wait for it to finish, then edit");
  const body = await readJson(request);
  const title = "title" in body ? autoCapitalize(cleanText(body.title, 150)) : sub.title;
  const artist = "artist" in body ? autoCapitalize(cleanText(body.artist, 150)) : sub.artist;
  if (!title || !artist) throw new HttpError(400, "Title and artist are required");
  let year = sub.year;
  if ("year" in body) {
    const raw = body.year === null ? "" : String(body.year).trim();
    year = raw === "" ? null : Number.parseInt(raw, 10);
    if (year !== null && (!/^\d{4}$/.test(raw) || year < 1900 || year > new Date().getUTCFullYear() + 1)) throw new HttpError(400, "Year looks wrong");
  }

  const key = submissionKey(title, artist);
  const { albums } = await loadCatalogPayload(env);
  const inCatalogue = Object.hasOwn(albums, slugify(`${title} ${artist}`))
    ? slugify(`${title} ${artist}`)
    : Object.keys(albums).find((slug) => submissionKey(albums[slug].title, albums[slug].artist) === key);
  if (inCatalogue) {
    // The corrected album is already in the catalogue: link the suggestion to it, as an
    // import would, so readers' list entries move to the real album.
    await env.DB.prepare("UPDATE album_submissions SET title = ?, artist = ?, year = ?, album_slug = ? WHERE id = ?")
      .bind(albums[inCatalogue].title, albums[inCatalogue].artist, albums[inCatalogue].year ?? year, inCatalogue, id)
      .run();
    await completeImport(env, { id, title, artist, album_slug: inCatalogue });
    return json({ submission: { id, title, artist, year, albumSlug: inCatalogue, status: "imported" }, linked: true });
  }
  const twin = await openSubmissionFor(env, key);
  if (twin && twin.id !== id) throw new HttpError(409, "Another open suggestion already has these details: reject this one instead");

  const autoSlug = !sub.album_slug || sub.album_slug === slugify(`${sub.title} ${sub.artist}`);
  const albumSlug = sub.album_slug && autoSlug ? slugify(`${title} ${artist}`) : sub.album_slug;
  try {
    await env.DB.prepare("UPDATE album_submissions SET title = ?, artist = ?, year = ?, album_slug = ? WHERE id = ? AND status IN ('pending', 'approved')")
      .bind(title, artist, year, albumSlug, id)
      .run();
  } catch (err) {
    if (String(err).includes("UNIQUE")) throw new HttpError(409, `${albumSlug} is already used by another submission`);
    throw err;
  }
  return json({ submission: { id, title, artist, year, albumSlug, status: sub.status } });
}

async function adminReject(request, env, { id }) {
  await requireAdmin(request, env);
  const body = await readJson(request);
  const reason = cleanText(body.reason, 300) || null;
  const res = await env.DB.prepare(
    "UPDATE album_submissions SET status = 'rejected', reject_reason = ?, reviewed_at = ? WHERE id = ? AND status IN ('pending', 'approved')"
  )
    .bind(reason, Date.now(), id)
    .run();
  if (!res.meta.changes) throw new HttpError(404, "Submission not found or already imported/rejected");
  // Rejected albums drop out of everyone's lists.
  await env.DB.prepare("DELETE FROM list_items WHERE submission_id = ?").bind(id).run();
  return json({ ok: true });
}

// --- Legacy import queue (bearer token; unused since imports run from Admin → Imports) ---

async function importQueue(request, env) {
  requireImportToken(request, env);
  const { results } = await env.DB.prepare(
    "SELECT id, title, artist, year, album_slug, genre, label, note FROM album_submissions WHERE status = 'approved' ORDER BY reviewed_at"
  ).all();
  return json({ submissions: results });
}

/**
 * Legacy: marks a submission imported after its album was added by hand (bearer token).
 * Unused since imports run from Admin → Imports; kept for manual catalogue fixes.
 */
async function markImported(request, env, { id }) {
  requireImportToken(request, env);
  const sub = await env.DB.prepare("SELECT * FROM album_submissions WHERE id = ? AND status = 'approved'").bind(id).first();
  if (!sub) throw new HttpError(404, "Approved submission not found");
  invalidateCatalog();
  const catalog = await getCatalog(env);
  if (!catalog.has(sub.album_slug)) {
    throw new HttpError(409, `${sub.album_slug} is not in the catalogue yet`);
  }
  const indexNow = await completeImport(env, sub);
  return json({ ok: true, indexNow });
}

// --- Public catalogue ---

/** The archive's album catalogue: albums.json's shape plus a `cover` URL per album. */
async function getCatalogJson(request, env) {
  const payload = await loadCatalogPayload(env);
  return json({ title: "bordawax Album Archive", updated: payload.updated, albums: payload.albums }, 200, {
    "Cache-Control": "public, max-age=60",
  });
}

/** Tracks and personnel for one album, in the data/tracks/<slug>.json shape. */
async function getAlbumDetailsJson(request, env, { slug }) {
  const details = await loadAlbumDetails(env, slug);
  if (!details) throw new HttpError(404, "Album not found");
  return json(details, 200, { "Cache-Control": "public, max-age=300" });
}

// --- Community ---

/**
 * Rebuilds the Community snapshot from every user's counted list (run by cron,
 * and on demand by admins via POST /api/admin/community/rebuild).
 * @param {object} env
 * @returns {Promise<{ ranks: string[], ballotCount: number, published: boolean }>}
 */
export async function rebuildCommunity(env) {
  const catalog = await getCatalog(env);
  const { results } = await env.DB.prepare(
    `SELECT li.list_id, li.album_slug
       FROM list_items li JOIN lists l ON l.id = li.list_id
      WHERE l.is_counted = 1 AND li.album_slug IS NOT NULL
      ORDER BY li.list_id, li.position`
  ).all();
  const byList = new Map();
  for (const row of results) {
    if (!byList.has(row.list_id)) byList.set(row.list_id, []);
    byList.get(row.list_id).push(row.album_slug);
  }
  const ranking = buildCommunityRanking([...byList.values()], catalog);
  await env.DB.batch([
    env.DB.prepare("INSERT INTO community_snapshot (ranks_json, ballot_count, built_at) VALUES (?, ?, ?)").bind(
      JSON.stringify(ranking.ranks),
      ranking.ballotCount,
      Date.now()
    ),
    env.DB.prepare("DELETE FROM community_snapshot WHERE id NOT IN (SELECT id FROM community_snapshot ORDER BY id DESC LIMIT 24)"),
  ]);
  return ranking;
}

async function getCommunity(request, env) {
  const row = await env.DB.prepare("SELECT ranks_json, ballot_count, built_at FROM community_snapshot ORDER BY id DESC LIMIT 1").first();
  const ranks = row ? JSON.parse(row.ranks_json) : [];
  return json(
    {
      ranks,
      ballotCount: row?.ballot_count || 0,
      builtAt: row?.built_at || null,
      published: ranks.length > 0,
      minBallots: COMMUNITY_DEFAULTS.minBallots,
      minLength: COMMUNITY_DEFAULTS.minLength,
    },
    200,
    { "Cache-Control": "public, max-age=300" }
  );
}

async function adminRebuildCommunity(request, env) {
  await requireAdmin(request, env);
  return json(await rebuildCommunity(env));
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------

const ROUTES = [
  ["GET", "/api/me", getMe],
  ["POST", "/api/auth/logout", (req, env) => logout(req, env)],
  ["GET", "/api/auth/dev/login", (req, env) => devLogin(req, env)],
  ["POST", "/api/auth/register", registerHandler],
  ["POST", "/api/auth/verify", verifyHandler],
  ["POST", "/api/auth/login", loginHandler],
  ["POST", "/api/auth/password/forgot", forgotHandler],
  ["POST", "/api/auth/password/reset", resetHandler],
  ["GET", "/api/account", getAccount],
  ["DELETE", "/api/account", deleteAccountHandler],
  ["POST", "/api/account/password", changePasswordHandler],
  ["DELETE", "/api/account/identities/:provider", disconnectHandler],
  ["GET", "/api/auth/:provider/login", (req, env, p) => startLogin(p.provider, req, env)],
  ["GET", "/api/auth/:provider/callback", (req, env, p) => finishLogin(p.provider, req, env)],
  ["GET", "/api/lists", getMyLists],
  ["POST", "/api/lists", createList],
  ["GET", "/api/lists/:id", getList],
  ["PATCH", "/api/lists/:id", updateList],
  ["DELETE", "/api/lists/:id", deleteList],
  ["PUT", "/api/lists/:id/items", replaceItems],
  ["POST", "/api/lists/:id/count", setCounted],
  ["GET", "/api/u/:handle/:slug", getPublicList],
  ["GET", "/api/submissions", getMySubmissions],
  ["POST", "/api/submissions", createSubmission],
  ["GET", "/api/admin/attention", adminAttention],
  ["GET", "/api/admin/submissions", adminListSubmissions],
  ["POST", "/api/admin/submissions/:id/approve", adminApprove],
  ["POST", "/api/admin/submissions/:id/reject", adminReject],
  ["PATCH", "/api/admin/submissions/:id", adminEditSubmission],
  ["POST", "/api/admin/community/rebuild", adminRebuildCommunity],
  ["GET", "/api/admin/import-queue", importQueue],
  ["POST", "/api/admin/import-queue/:id/imported", markImported],
  ["GET", "/api/community", getCommunity],
  ["GET", "/api/catalog", getCatalogJson],
  ["GET", "/api/albums/:slug/details", getAlbumDetailsJson],
  ["GET", "/api/albums/:slug/previews", getAlbumPreviews],
  ...collectionRoutes({ requireUser, getCatalog }),
  ...quizRoutes({ requireUser }),
  ...importRoutes({ requireAdmin }),
  ...albumAdminRoutes({ requireAdmin }),
  ...commentRoutes({ currentUser, requireUser, requireAdmin, getCatalog }),
];

/** Routes the import script calls with a bearer token (exempt from the browser Origin check). */
const TOKEN_ROUTES = new Set(["/api/admin/import-queue/:id/imported"]);

/**
 * Handles an /api/* request.
 * @param {Request} request
 * @param {object} env
 * @returns {Promise<Response>}
 */
export async function handleApi(request, env) {
  const url = new URL(request.url);
  try {
    for (const [method, pattern, handler] of ROUTES) {
      const params = match(pattern, url.pathname);
      if (!params) continue;
      if (request.method !== method) continue;
      const unsafe = !["GET", "HEAD", "OPTIONS"].includes(method);
      if (unsafe && !TOKEN_ROUTES.has(pattern) && !isSameOrigin(request, url.origin)) {
        return error(403, "Cross-site request blocked");
      }
      return await handler(request, env, params);
    }
    const pathExists = ROUTES.some(([, pattern]) => match(pattern, url.pathname));
    return error(pathExists ? 405 : 404, pathExists ? "Method not allowed" : "Not found");
  } catch (err) {
    if (err instanceof HttpError) return error(err.status, err.message);
    console.error(err);
    return error(500, "Something went wrong");
  }
}
