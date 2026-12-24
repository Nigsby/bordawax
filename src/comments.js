/**
 * @fileoverview Public album comments: posting, own deletion, reporting, and
 * admin moderation (soft delete with reason, restore, per-user blocking).
 * Bodies are plain text only; the front end always renders them escaped.
 *
 * The pure helpers at the top hold the validation and permission rules (and
 * are unit tested); the handlers below only add the database work.
 */

import { HttpError, cleanText, json, randomId, readJson } from "./http.js";
import { rateLimit } from "./ratelimit.js";

export const MAX_BODY_LENGTH = 1000;
export const MAX_REASON_LENGTH = 200;
/** Reports from this many different users hide a comment until an admin reviews it. */
export const AUTO_HIDE_REPORTS = 3;
export const PAGE_SIZE = 20;
export const MAX_PER_DAY = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
const COMMENT_BODY_BYTES = 8 * 1024;

// ---------------------------------------------------------------------------
// Pure rules
// ---------------------------------------------------------------------------

/**
 * Normalises a comment body: unifies line endings, strips control characters
 * and trailing spaces, trims, and keeps at most two consecutive blank lines.
 * @param {unknown} value
 * @returns {string} "" for non-strings
 */
export function normaliseBody(value) {
  if (typeof value !== "string") return "";
  const lines = value
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "")
    .split("\n")
    .map((line) => line.replace(/\s+$/, ""));
  const out = [];
  let blanks = 0;
  for (const line of lines) {
    blanks = line ? 0 : blanks + 1;
    if (blanks <= 2) out.push(line);
  }
  return out.join("\n").trim();
}

/** Length in characters (code points, so an emoji counts once). */
export function bodyLength(body) {
  return [...body].length;
}

/**
 * Validates a submitted body.
 * @param {unknown} value
 * @returns {{ ok: true, body: string } | { ok: false, error: string }}
 */
export function validateBody(value) {
  const body = normaliseBody(value);
  if (!body) return { ok: false, error: "Comment can't be empty" };
  if (bodyLength(body) > MAX_BODY_LENGTH) return { ok: false, error: `Comments are limited to ${MAX_BODY_LENGTH} characters` };
  return { ok: true, body };
}

/** True when reports have hidden a comment that no admin has reviewed yet. */
export function isAutoHidden(comment) {
  return comment.report_count >= AUTO_HIDE_REPORTS && comment.reviewed_at == null;
}

/** True when the public (and the author) can see the comment. */
export function isPubliclyVisible(comment) {
  return comment.deleted_at == null && !isAutoHidden(comment);
}

/** Signed in and not blocked from commenting. */
export function canPost(user) {
  return Boolean(user) && !user.comments_blocked;
}

/** Authors may delete their own live comments (admins use the admin route). */
export function canDeleteOwn(user, comment) {
  return Boolean(user) && comment.user_id === user.id && comment.deleted_at == null;
}

/** Anyone signed in may report someone else's live comment. */
export function canReport(user, comment) {
  return Boolean(user) && comment.user_id !== user.id && comment.deleted_at == null;
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

function parseBefore(url) {
  const before = Number(url.searchParams.get("before"));
  return Number.isFinite(before) && before > 0 ? before : Number.MAX_SAFE_INTEGER;
}

/** Shape sent to browsers. */
function publicComment(row, viewer) {
  return {
    id: row.id,
    body: row.body,
    createdAt: row.created_at,
    author: { handle: row.handle, name: row.name, avatarUrl: row.avatar_url },
    mine: Boolean(viewer) && row.user_id === viewer.id,
  };
}

/** Rows are fetched one past the page size to know whether there's more. */
function page(rows) {
  const more = rows.length > PAGE_SIZE;
  const items = more ? rows.slice(0, PAGE_SIZE) : rows;
  return { items, nextBefore: more ? items[items.length - 1].created_at : null };
}

/** SQL condition matching isPubliclyVisible (also used by the server-rendered album pages). */
export const VISIBLE_SQL = `c.deleted_at IS NULL AND NOT (c.report_count >= ${AUTO_HIDE_REPORTS} AND c.reviewed_at IS NULL)`;

/**
 * Builds the comment routes. Auth helpers are passed in (rather than imported
 * from routes.js) to keep the module graph acyclic.
 * @param {{
 *   currentUser: (request: Request, env: object) => Promise<object | null>,
 *   requireUser: (request: Request, env: object) => Promise<object>,
 *   requireAdmin: (request: Request, env: object) => Promise<object>,
 *   getCatalog: (env: object) => Promise<Set<string>>,
 * }} deps
 * @returns {Array<[string, string, Function]>}
 */
export function commentRoutes({ currentUser, requireUser, requireAdmin, getCatalog }) {
  async function loadComment(env, id) {
    const row = await env.DB.prepare("SELECT * FROM comments WHERE id = ?").bind(id).first();
    if (!row) throw new HttpError(404, "Comment not found");
    return row;
  }

  async function listAlbumComments(request, env, { slug }) {
    const url = new URL(request.url);
    const viewer = await currentUser(request, env);
    const { results } = await env.DB.prepare(
      `SELECT c.id, c.body, c.created_at, c.user_id, u.handle, u.name, u.avatar_url
         FROM comments c JOIN users u ON u.id = c.user_id
        WHERE c.album_slug = ? AND c.created_at < ? AND ${VISIBLE_SQL}
        ORDER BY c.created_at DESC LIMIT ?`
    )
      .bind(slug, parseBefore(url), PAGE_SIZE + 1)
      .all();
    const { items, nextBefore } = page(results);
    return json(
      { comments: items.map((r) => publicComment(r, viewer)), nextBefore },
      200,
      // Signed-in responses carry `mine` flags, so they must never be shared.
      { "Cache-Control": viewer ? "private, no-store" : "public, max-age=30" }
    );
  }

  async function postComment(request, env, { slug }) {
    const user = await requireUser(request, env);
    const flags = await env.DB.prepare("SELECT comments_blocked FROM users WHERE id = ?").bind(user.id).first();
    if (!canPost({ ...user, comments_blocked: flags?.comments_blocked })) throw new HttpError(403, "You can't post comments");
    if (!(await getCatalog(env)).has(slug)) throw new HttpError(404, "Album not found");
    const result = validateBody((await readJson(request, COMMENT_BODY_BYTES))?.body);
    if (!result.ok) throw new HttpError(400, result.error);

    await rateLimit(env, [`comment:user:${user.id}`], {
      binding: "COMMENT_LIMITER",
      message: "You're commenting too quickly. Please wait a minute.",
    });
    const now = Date.now();
    // Deleted comments still count, so delete-and-repost can't dodge the limit.
    const recent = await env.DB.prepare("SELECT COUNT(*) AS n FROM comments WHERE user_id = ? AND created_at > ?")
      .bind(user.id, now - DAY_MS)
      .first();
    if ((recent?.n || 0) >= MAX_PER_DAY) throw new HttpError(429, `You can post up to ${MAX_PER_DAY} comments a day`);

    const id = randomId();
    await env.DB.prepare("INSERT INTO comments (id, album_slug, user_id, body, created_at) VALUES (?, ?, ?, ?, ?)")
      .bind(id, slug, user.id, result.body, now)
      .run();
    const row = { id, body: result.body, created_at: now, user_id: user.id, handle: user.handle, name: user.name, avatar_url: user.avatar_url };
    return json({ comment: publicComment(row, user) }, 201);
  }

  async function deleteOwnComment(request, env, { id }) {
    const user = await requireUser(request, env);
    const row = await loadComment(env, id);
    if (row.user_id !== user.id) throw new HttpError(403, "You can only delete your own comments");
    if (!canDeleteOwn(user, row)) throw new HttpError(404, "Comment not found");
    await env.DB.prepare("UPDATE comments SET deleted_at = ?, deleted_by = ? WHERE id = ?").bind(Date.now(), user.id, id).run();
    return json({ ok: true });
  }

  async function reportComment(request, env, { id }) {
    const user = await requireUser(request, env);
    const row = await loadComment(env, id);
    if (row.user_id === user.id) throw new HttpError(400, "You can't report your own comment");
    if (!canReport(user, row)) throw new HttpError(404, "Comment not found");
    const body = await readJson(request, 2 * 1024);
    const reason = cleanText(body?.reason, MAX_REASON_LENGTH) || null;
    const res = await env.DB.prepare(
      "INSERT OR IGNORE INTO comment_reports (comment_id, user_id, reason, created_at) VALUES (?, ?, ?, ?)"
    )
      .bind(id, user.id, reason, Date.now())
      .run();
    if (res.meta.changes) {
      await env.DB.prepare("UPDATE comments SET report_count = report_count + 1 WHERE id = ?").bind(id).run();
    }
    return json({ ok: true, alreadyReported: !res.meta.changes });
  }

  // --- Admin moderation ---

  const ADMIN_SELECT = `SELECT c.*, u.handle, u.name, u.avatar_url, u.comments_blocked,
            (SELECT GROUP_CONCAT(r.reason, ' | ') FROM comment_reports r WHERE r.comment_id = c.id AND r.reason IS NOT NULL) AS report_reasons
       FROM comments c JOIN users u ON u.id = c.user_id`;

  function adminComment(row) {
    return {
      id: row.id,
      albumSlug: row.album_slug,
      body: row.body,
      createdAt: row.created_at,
      author: { id: row.user_id, handle: row.handle, name: row.name, avatarUrl: row.avatar_url, commentsBlocked: Boolean(row.comments_blocked) },
      deletedAt: row.deleted_at,
      deletedByAuthor: row.deleted_at != null && row.deleted_by === row.user_id,
      deleteReason: row.delete_reason,
      reportCount: row.report_count,
      reportReasons: row.report_reasons ? row.report_reasons.split(" | ") : [],
      reviewedAt: row.reviewed_at,
      hidden: !isPubliclyVisible(row),
    };
  }

  async function adminListComments(request, env) {
    await requireAdmin(request, env);
    const url = new URL(request.url);
    const reported = url.searchParams.get("filter") === "reported";
    const where = reported ? "c.report_count > 0 AND c.created_at < ?" : "c.created_at < ?";
    const { results } = await env.DB.prepare(`${ADMIN_SELECT} WHERE ${where} ORDER BY c.created_at DESC LIMIT ?`)
      .bind(parseBefore(url), PAGE_SIZE + 1)
      .all();
    const { items, nextBefore } = page(results);
    return json({ comments: items.map(adminComment), nextBefore });
  }

  async function adminDeleteComment(request, env, { id }) {
    const admin = await requireAdmin(request, env);
    const reason = cleanText((await readJson(request, 2 * 1024))?.reason, MAX_REASON_LENGTH);
    if (!reason) throw new HttpError(400, "A reason is required");
    await loadComment(env, id);
    await env.DB.prepare("UPDATE comments SET deleted_at = ?, deleted_by = ?, delete_reason = ?, reviewed_at = ? WHERE id = ?")
      .bind(Date.now(), admin.id, reason, Date.now(), id)
      .run();
    return json({ ok: true });
  }

  /** Undeletes and marks reviewed, so existing and future reports no longer auto-hide it. */
  async function adminRestoreComment(request, env, { id }) {
    await requireAdmin(request, env);
    await loadComment(env, id);
    await env.DB.prepare("UPDATE comments SET deleted_at = NULL, deleted_by = NULL, delete_reason = NULL, reviewed_at = ? WHERE id = ?")
      .bind(Date.now(), id)
      .run();
    return json({ ok: true });
  }

  async function adminSearchUsers(request, env) {
    await requireAdmin(request, env);
    const q = cleanText(new URL(request.url).searchParams.get("q"), 80);
    const like = `%${q.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
    const { results } = await env.DB.prepare(
      `SELECT u.id, u.handle, u.name, u.avatar_url, u.is_admin, u.comments_blocked, u.created_at,
              (SELECT COUNT(*) FROM comments c WHERE c.user_id = u.id AND c.deleted_at IS NULL) AS comment_count
         FROM users u
        WHERE u.handle LIKE ?1 ESCAPE '\\' OR u.name LIKE ?1 ESCAPE '\\'
        ORDER BY u.created_at DESC LIMIT 25`
    )
      .bind(like)
      .all();
    return json({
      users: results.map((u) => ({
        id: u.id,
        handle: u.handle,
        name: u.name,
        avatarUrl: u.avatar_url,
        isAdmin: Boolean(u.is_admin),
        commentsBlocked: Boolean(u.comments_blocked),
        commentCount: u.comment_count,
        createdAt: u.created_at,
      })),
    });
  }

  async function adminSetCommentsBlocked(request, env, { id }) {
    await requireAdmin(request, env);
    const body = await readJson(request, 1024);
    if (typeof body?.blocked !== "boolean") throw new HttpError(400, "blocked must be true or false");
    const res = await env.DB.prepare("UPDATE users SET comments_blocked = ? WHERE id = ?").bind(body.blocked ? 1 : 0, id).run();
    if (!res.meta.changes) throw new HttpError(404, "User not found");
    return json({ ok: true, blocked: body.blocked });
  }

  async function adminUserComments(request, env, { id }) {
    await requireAdmin(request, env);
    const { results } = await env.DB.prepare(`${ADMIN_SELECT} WHERE c.user_id = ? ORDER BY c.created_at DESC LIMIT 50`).bind(id).all();
    return json({ comments: results.map(adminComment) });
  }

  return [
    ["GET", "/api/albums/:slug/comments", listAlbumComments],
    ["POST", "/api/albums/:slug/comments", postComment],
    ["DELETE", "/api/comments/:id", deleteOwnComment],
    ["POST", "/api/comments/:id/report", reportComment],
    ["GET", "/api/admin/comments", adminListComments],
    ["DELETE", "/api/admin/comments/:id", adminDeleteComment],
    ["POST", "/api/admin/comments/:id/restore", adminRestoreComment],
    ["GET", "/api/admin/users", adminSearchUsers],
    ["POST", "/api/admin/users/:id/comments-blocked", adminSetCommentsBlocked],
    ["GET", "/api/admin/users/:id/comments", adminUserComments],
  ];
}
