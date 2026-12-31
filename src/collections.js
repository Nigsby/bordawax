/**
 * @fileoverview A signed-in user's record collection ("Owned" and "Wish list"), set with the
 * Own it / Want it buttons on album pop-ups and pages. Stored in collection_items, one row per
 * album, so an album is either owned or wanted, never both.
 *
 *   GET    /api/collection              { owned: [{ album, at }], wanted: [{ album, at }] }, newest first
 *   PUT    /api/collection/:slug        { kind: "owned" | "wanted" } -> { album, kind }
 *   DELETE /api/collection/:slug        -> { album, kind: null }
 */

import { HttpError, json, readJson } from "./http.js";

export const COLLECTION_KINDS = ["owned", "wanted"];
// A generous ceiling against abuse; the catalogue is a few hundred albums.
const MAX_ITEMS = 2000;

async function getCollection(request, env, deps) {
  const user = await deps.requireUser(request, env);
  const { results } = await env.DB.prepare(
    "SELECT album_slug, kind, created_at FROM collection_items WHERE user_id = ? ORDER BY created_at DESC"
  )
    .bind(user.id)
    .all();
  const out = { owned: [], wanted: [] };
  for (const r of results) out[r.kind]?.push({ album: r.album_slug, at: r.created_at });
  return json(out, 200, { "Cache-Control": "private, no-store" });
}

async function setCollection(request, env, deps, { slug }) {
  const user = await deps.requireUser(request, env);
  const body = await readJson(request, 1024);
  if (!COLLECTION_KINDS.includes(body?.kind)) throw new HttpError(400, `kind must be one of: ${COLLECTION_KINDS.join(", ")}`);
  if (!(await deps.getCatalog(env)).has(slug)) throw new HttpError(404, "Album not found");
  const { n } = await env.DB.prepare("SELECT COUNT(*) AS n FROM collection_items WHERE user_id = ?").bind(user.id).first();
  if (n >= MAX_ITEMS) throw new HttpError(400, `Your collection is full (${MAX_ITEMS} albums)`);
  // One row per album: switching Want it -> Own it moves the album rather than adding it twice.
  await env.DB.prepare(
    `INSERT INTO collection_items (user_id, album_slug, kind, created_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (user_id, album_slug) DO UPDATE SET kind = excluded.kind, created_at = excluded.created_at`
  )
    .bind(user.id, slug, body.kind, Date.now())
    .run();
  return json({ album: slug, kind: body.kind });
}

async function removeFromCollection(request, env, deps, { slug }) {
  const user = await deps.requireUser(request, env);
  await env.DB.prepare("DELETE FROM collection_items WHERE user_id = ? AND album_slug = ?").bind(user.id, slug).run();
  return json({ album: slug, kind: null });
}

/**
 * Collection routes, in the [method, pattern, handler] shape used by routes.js.
 * @param {{ requireUser: Function, getCatalog: Function }} deps
 */
export function collectionRoutes(deps) {
  return [
    ["GET", "/api/collection", (req, env) => getCollection(req, env, deps)],
    ["PUT", "/api/collection/:slug", (req, env, p) => setCollection(req, env, deps, p)],
    ["DELETE", "/api/collection/:slug", (req, env, p) => removeFromCollection(req, env, deps, p)],
  ];
}
