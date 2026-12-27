/**
 * @fileoverview Admin → Albums: browse, edit, re-cover, hide and delete catalogue
 * albums in D1. Every change writes an `album_edits` row (migration 0006) holding the
 * full previous albums row, then drops this isolate's catalogue cache so the archive,
 * album pages, sitemap and /api/catalog show it straight away (other isolates refresh
 * within a minute). Albums on a source list (data/lists.json) can't be hidden or
 * deleted: the rankings would lose an entry.
 */

import { GENRE_STYLES } from "../js/config.js";
import { coverUrl, invalidateCatalog } from "./catalog-db.js";
import { HttpError, json, readJson } from "./http.js";
import { THUMB_SIZE, thumbUrl } from "./importer/covers.js";
import { coverContentType, coverKey, imageInfo } from "./importer/image.js";
import { MIN_COVER_PX } from "./importer/validate.js";
import { UA, io } from "./importer/wikipedia.js";
import { submitToIndexNow } from "./indexnow.js";

const PAGE_SIZE = 50;
const MAX_COVER_BYTES = 8 * 1024 * 1024;
const MAX_THUMB_BYTES = 300 * 1024;
const MAX_THUMB_PX = 400;
const MAX_TRACKS = 60;
const MAX_PEOPLE = 100;
const FETCH_TIMEOUT_MS = 20_000;
const DURATION_RE = /^\d{1,2}:\d{2}$/;

async function sourceListsBySlug(env) {
  const res = await env.ASSETS.fetch("https://assets.local/data/lists.json");
  if (!res.ok) throw new HttpError(500, "Could not read data/lists.json");
  const doc = await res.json();
  const out = new Map();
  for (const [key, list] of Object.entries(doc?.lists || {})) {
    for (const slug of list.ranks || []) {
      if (!out.has(slug)) out.set(slug, []);
      if (!out.get(slug).includes(key)) out.get(slug).push(key);
    }
  }
  return out;
}

async function albumRow(env, slug) {
  const row = await env.DB.prepare("SELECT * FROM albums WHERE slug = ?").bind(slug).first();
  if (!row) throw new HttpError(404, "Album not found");
  return row;
}

function auditStatement(env, slug, adminId, action, before, changes) {
  return env.DB.prepare(
    "INSERT INTO album_edits (slug, admin_id, action, before_json, changes_json, created_at) VALUES (?, ?, ?, ?, ?, ?)"
  ).bind(slug, adminId, action, before ? JSON.stringify(before) : null, changes ? JSON.stringify(changes) : null, Date.now());
}

async function usage(env, slug) {
  const [lists, items, comments] = await Promise.all([
    sourceListsBySlug(env),
    env.DB.prepare("SELECT COUNT(*) AS n FROM list_items WHERE album_slug = ?").bind(slug).first(),
    env.DB.prepare("SELECT COUNT(*) AS n FROM comments WHERE album_slug = ?").bind(slug).first(),
  ]);
  return { sourceLists: lists.get(slug) || [], userLists: items.n, comments: comments.n };
}

/** GET /api/admin/albums?q=&offset= : 50 albums per page (hidden ones included), by artist then title. */
async function listAlbums(request, env, deps) {
  await deps.requireAdmin(request, env);
  const url = new URL(request.url);
  const q = (url.searchParams.get("q") || "").trim().toLowerCase().slice(0, 100);
  const offset = Math.max(0, Number.parseInt(url.searchParams.get("offset") || "0", 10) || 0);
  const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const where = q ? "WHERE lower(title) LIKE ?1 ESCAPE '\\' OR lower(artist) LIKE ?1 ESCAPE '\\' OR slug LIKE ?1 ESCAPE '\\'" : "";
  const params = q ? [like] : [];
  const total = (await env.DB.prepare(`SELECT COUNT(*) AS n FROM albums ${where}`).bind(...params).first()).n;
  const { results } = await env.DB.prepare(
    `SELECT slug, title, artist, year, genre, hidden, track_source, cover_key, thumb_key, updated_at FROM albums ${where}
      ORDER BY lower(artist), lower(title), slug LIMIT ${PAGE_SIZE} OFFSET ${offset}`
  )
    .bind(...params)
    .all();
  const lists = await sourceListsBySlug(env);
  return json({
    total,
    pageSize: PAGE_SIZE,
    albums: results.map((r) => ({
      slug: r.slug,
      title: r.title,
      artist: r.artist,
      year: r.year,
      genre: r.genre,
      hidden: Boolean(r.hidden),
      track_source: r.track_source,
      thumb: coverUrl(r.thumb_key || r.cover_key),
      cover: coverUrl(r.cover_key),
      updated_at: r.updated_at,
      inSourceLists: lists.has(r.slug),
    })),
  });
}

function publicAlbum(row) {
  return {
    slug: row.slug,
    title: row.title,
    artist: row.artist,
    year: row.year,
    genre: row.genre,
    label: row.label,
    note: row.note,
    hidden: Boolean(row.hidden),
    track_source: row.track_source,
    apple_id: row.apple_id ?? null,
    tracks: JSON.parse(row.tracks_json || "[]"),
    personnel: row.personnel_json ? JSON.parse(row.personnel_json) : null,
    cover: coverUrl(row.cover_key),
    thumb: coverUrl(row.thumb_key),
    cover_width: row.cover_width,
    cover_height: row.cover_height,
    cover_source: row.cover_source,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

/** GET /api/admin/albums/:slug : the full album, where it's used and its last 10 edits. */
async function getAlbum(request, env, deps, { slug }) {
  await deps.requireAdmin(request, env);
  const row = await albumRow(env, slug);
  const { results: edits } = await env.DB.prepare(
    `SELECT e.id, e.action, e.created_at, u.handle FROM album_edits e LEFT JOIN users u ON u.id = e.admin_id
      WHERE e.slug = ? ORDER BY e.id DESC LIMIT 10`
  )
    .bind(slug)
    .all();
  return json({
    album: publicAlbum(row),
    usage: await usage(env, slug),
    edits: edits.map((e) => ({ id: e.id, action: e.action, admin: e.handle || null, created_at: e.created_at })),
  });
}

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/** Trimmed string or an error message; `required` rejects blanks. */
function text(value, max, { required = false } = {}) {
  if (value === null || value === undefined) value = "";
  if (typeof value !== "string" && typeof value !== "number") return { error: "Must be text" };
  const s = String(value).trim();
  if (required && !s) return { error: "Required" };
  if (s.length > max) return { error: `At most ${max} characters` };
  return { value: s };
}

/**
 * Validates a PUT body. Returns { changes, errors } where changes holds the albums
 * columns to set (tracks/personnel as JSON strings) and errors maps field -> message.
 * @param {object} body
 */
export function validateAlbumEdit(body) {
  const errors = {};
  const changes = {};
  const field = (name, result, column = name) => {
    if (result.error) errors[name] = result.error;
    else changes[column] = result.value;
  };
  if ("title" in body) field("title", text(body.title, 200, { required: true }));
  if ("artist" in body) field("artist", text(body.artist, 200, { required: true }));
  if ("label" in body) field("label", text(body.label, 200));
  if ("note" in body) field("note", text(body.note, 500));
  if ("year" in body) {
    const maxYear = new Date().getUTCFullYear() + 1;
    const year = typeof body.year === "string" && /^\d+$/.test(body.year.trim()) ? Number(body.year.trim()) : body.year;
    if (!Number.isInteger(year) || year < 1900 || year > maxYear) errors.year = `Must be a year from 1900 to ${maxYear}`;
    else changes.year = year;
  }
  if ("genre" in body) {
    const genre = typeof body.genre === "string" ? body.genre.trim() : "";
    if (!Object.hasOwn(GENRE_STYLES, genre)) errors.genre = `Must be one of: ${Object.keys(GENRE_STYLES).join(", ")}`;
    else changes.genre = genre;
  }
  if ("track_source" in body) {
    if (body.track_source !== "canonical" && body.track_source !== "wikipedia") errors.track_source = "Must be canonical or wikipedia";
    else changes.track_source = body.track_source;
  }
  // The Apple Music album (iTunes collectionId) used for track previews; empty clears it.
  if ("apple_id" in body) {
    const id = body.apple_id === null ? "" : String(body.apple_id).trim();
    if (id && !/^\d{5,15}$/.test(id)) errors.apple_id = "Digits only (the number at the end of the Apple Music album link), or leave blank";
    else changes.apple_id = id || null;
  }
  if ("tracks" in body) {
    const tracks = body.tracks;
    if (!Array.isArray(tracks) || tracks.length < 1 || tracks.length > MAX_TRACKS) {
      errors.tracks = `Between 1 and ${MAX_TRACKS} tracks`;
    } else {
      const out = [];
      tracks.forEach((t, i) => {
        const n = i + 1;
        if (!isObject(t)) return (errors[`tracks.${n}`] = "Invalid track");
        const title = text(t.title, 200, { required: true });
        const duration = text(t.duration, 5);
        const writer = text(t.writer, 300);
        const credit = text(t.credit, 300);
        if (title.error) errors[`tracks.${n}.title`] = title.error;
        if (duration.error || (duration.value && !DURATION_RE.test(duration.value))) errors[`tracks.${n}.duration`] = "Use m:ss, or leave blank";
        if (writer.error) errors[`tracks.${n}.writer`] = writer.error;
        if (credit.error) errors[`tracks.${n}.credit`] = credit.error;
        out.push({ number: n, title: title.value, duration: duration.value, writer: writer.value, credit: credit.value });
      });
      changes.tracks_json = JSON.stringify(out);
    }
  }
  if ("personnel" in body) {
    const p = body.personnel;
    if (p === null) changes.personnel_json = null;
    else if (!isObject(p)) errors.personnel = "Must be { musicians, production } or null";
    else {
      const out = {};
      for (const group of ["musicians", "production"]) {
        const people = p[group] ?? [];
        if (!Array.isArray(people) || people.length > MAX_PEOPLE) {
          errors[`personnel.${group}`] = `At most ${MAX_PEOPLE} people`;
          continue;
        }
        out[group] = people.map((person, i) => {
          const name = text(person?.name, 200, { required: true });
          const roles = text(person?.roles, 300);
          if (!isObject(person) || name.error) errors[`personnel.${group}.${i + 1}.name`] = name.error || "Invalid entry";
          if (roles.error) errors[`personnel.${group}.${i + 1}.roles`] = roles.error;
          return { name: name.value, roles: roles.value };
        });
      }
      changes.personnel_json = JSON.stringify(out);
    }
  }
  return { changes, errors };
}

async function applyChange(env, slug, adminId, action, before, columns, changesForAudit) {
  const now = Date.now();
  const names = Object.keys(columns);
  const update = env.DB.prepare(`UPDATE albums SET ${[...names.map((c) => `${c} = ?`), "updated_at = ?"].join(", ")} WHERE slug = ?`).bind(
    ...names.map((c) => columns[c]),
    now,
    slug
  );
  await env.DB.batch([update, auditStatement(env, slug, adminId, action, before, changesForAudit)]);
  invalidateCatalog();
}

/** PUT /api/admin/albums/:slug : edit details, tracks and personnel (the slug never changes). */
async function updateAlbum(request, env, deps, { slug }) {
  const admin = await deps.requireAdmin(request, env);
  const before = await albumRow(env, slug);
  const body = await readJson(request, 256 * 1024);
  if (!isObject(body)) throw new HttpError(400, "Expected a JSON object");
  if ("slug" in body && body.slug !== slug) return json({ error: "Fix the highlighted fields", errors: { slug: "The slug can't be changed" } }, 400);
  const { changes, errors } = validateAlbumEdit(body);
  if (Object.keys(errors).length) return json({ error: "Fix the highlighted fields", errors }, 400);
  if (!Object.keys(changes).length) throw new HttpError(400, "Nothing to change");
  await applyChange(env, slug, admin.id, "update", before, changes, body);
  await submitToIndexNow([`https://bordawax.com/album/${slug}`]);
  return json({ album: publicAlbum(await albumRow(env, slug)) });
}

/** Reads a request body as bytes, refusing more than maxBytes. */
async function readBytes(request, maxBytes) {
  const declared = Number(request.headers.get("Content-Length") || 0);
  if (declared > maxBytes) throw new HttpError(413, `Image too large (max ${Math.round(maxBytes / 1024)} KB)`);
  const data = new Uint8Array(await request.arrayBuffer());
  if (data.length > maxBytes) throw new HttpError(413, `Image too large (max ${Math.round(maxBytes / 1024)} KB)`);
  return data;
}

/** Downloads an image like the importer does (same User-Agent), within a size limit. */
async function download(url, maxBytes) {
  let res;
  try {
    res = await io.fetch(url, { headers: UA, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), redirect: "follow" });
  } catch (err) {
    throw new HttpError(502, `Could not fetch the image: ${err?.message || err}`);
  }
  if (!res.ok) {
    await res.body?.cancel();
    throw new HttpError(502, `The image URL returned HTTP ${res.status}`);
  }
  if (Number(res.headers.get("Content-Length") || 0) > maxBytes) {
    await res.body?.cancel();
    throw new HttpError(413, "Image too large (max 8 MB)");
  }
  const data = new Uint8Array(await res.arrayBuffer());
  if (data.length > maxBytes) throw new HttpError(413, "Image too large (max 8 MB)");
  return data;
}

async function storeImage(env, data, ext) {
  const key = await coverKey(data, ext);
  await env.COVERS.put(key, data, {
    httpMetadata: { contentType: coverContentType(ext), cacheControl: "public, max-age=31536000, immutable" },
  });
  return key;
}

/**
 * POST /api/admin/albums/:slug/cover : a raw image/jpeg or image/png body, or JSON { url }.
 * Sets a thumbnail when one is available (the source's own, or the cover if it's small);
 * otherwise thumb_key is cleared and `needsThumb` tells the browser to upload one.
 */
async function replaceCover(request, env, deps, { slug }) {
  const admin = await deps.requireAdmin(request, env);
  const before = await albumRow(env, slug);
  const type = (request.headers.get("Content-Type") || "").toLowerCase().split(";")[0].trim();
  let data;
  let source;
  let sourceUrl = null;
  if (type === "image/jpeg" || type === "image/png") {
    data = await readBytes(request, MAX_COVER_BYTES);
    source = "Upload";
  } else if (type === "application/json") {
    const body = await readJson(request);
    let url;
    try {
      url = new URL(String(body?.url || "").trim());
    } catch (_) {
      throw new HttpError(400, "Enter a valid image URL");
    }
    if (url.protocol !== "https:") throw new HttpError(400, "The image URL must start with https://");
    sourceUrl = url.href;
    data = await download(sourceUrl, MAX_COVER_BYTES);
    source = sourceUrl;
  } else {
    throw new HttpError(415, "Send an image/jpeg or image/png body, or JSON { url }");
  }
  const { ext, width, height } = imageInfo(data);
  if (!ext || !width || !height) throw new HttpError(400, "That isn't a JPEG or PNG image");
  if (width < MIN_COVER_PX || height < MIN_COVER_PX) throw new HttpError(400, `The image is ${width}×${height}; covers must be at least ${MIN_COVER_PX}×${MIN_COVER_PX}`);
  const key = await storeImage(env, data, ext);

  let thumbKey = null;
  if (sourceUrl && thumbUrl(sourceUrl) && width > THUMB_SIZE) {
    try {
      const thumb = await download(thumbUrl(sourceUrl), MAX_THUMB_BYTES);
      const info = imageInfo(thumb);
      if (info.ext && info.width && info.width <= MAX_THUMB_PX) thumbKey = await storeImage(env, thumb, info.ext);
    } catch (_) {
      // no source thumbnail: the browser makes one
    }
  }
  if (!thumbKey && width <= THUMB_SIZE) thumbKey = key;

  const columns = { cover_key: key, cover_width: width, cover_height: height, cover_source: source, thumb_key: thumbKey };
  await applyChange(env, slug, admin.id, "cover", before, columns, columns);
  return json({ cover: coverUrl(key), thumb: coverUrl(thumbKey), width, height, source, needsThumb: !thumbKey });
}

/** POST /api/admin/albums/:slug/thumb : a raw image/jpeg thumbnail (max 300 KB, 400 px wide). */
async function replaceThumb(request, env, deps, { slug }) {
  const admin = await deps.requireAdmin(request, env);
  const before = await albumRow(env, slug);
  const type = (request.headers.get("Content-Type") || "").toLowerCase().split(";")[0].trim();
  if (type !== "image/jpeg") throw new HttpError(415, "Send an image/jpeg body");
  const data = await readBytes(request, MAX_THUMB_BYTES);
  const { ext, width, height } = imageInfo(data);
  if (ext !== ".jpg" || !width || !height) throw new HttpError(400, "That isn't a JPEG image");
  if (width > MAX_THUMB_PX) throw new HttpError(400, `Thumbnails must be at most ${MAX_THUMB_PX} px wide`);
  const key = await storeImage(env, data, ext);
  await applyChange(env, slug, admin.id, "thumb", before, { thumb_key: key }, { thumb_key: key, width, height });
  return json({ thumb: coverUrl(key) });
}

/** POST /api/admin/albums/:slug/hide and /unhide. */
async function setHidden(request, env, deps, { slug }, hidden) {
  const admin = await deps.requireAdmin(request, env);
  const before = await albumRow(env, slug);
  if (hidden) {
    const lists = (await sourceListsBySlug(env)).get(slug);
    if (lists) throw new HttpError(409, `It's ranked on ${lists.join(", ")}: hiding it would break the rankings`);
  }
  await applyChange(env, slug, admin.id, hidden ? "hide" : "unhide", before, { hidden: hidden ? 1 : 0 }, { hidden });
  return json({ hidden });
}

/** DELETE /api/admin/albums/:slug : only for albums nothing refers to (R2 covers are kept). */
async function deleteAlbum(request, env, deps, { slug }) {
  const admin = await deps.requireAdmin(request, env);
  const before = await albumRow(env, slug);
  const used = await usage(env, slug);
  const reasons = [];
  if (used.sourceLists.length) reasons.push(`it's ranked on ${used.sourceLists.join(", ")}`);
  if (used.userLists) reasons.push(`it's on ${used.userLists} user list${used.userLists === 1 ? "" : "s"}`);
  if (used.comments) reasons.push(`it has ${used.comments} comment${used.comments === 1 ? "" : "s"}`);
  if (reasons.length) throw new HttpError(409, `Can't delete: ${reasons.join("; ")}. Hide it instead.`);
  await env.DB.batch([
    auditStatement(env, slug, admin.id, "delete", before, null),
    env.DB.prepare("DELETE FROM albums WHERE slug = ?").bind(slug),
  ]);
  invalidateCatalog();
  return json({ deleted: slug });
}

/**
 * Album admin routes, in the [method, pattern, handler] shape used by routes.js.
 * @param {{ requireAdmin: Function }} deps
 */
export function albumAdminRoutes(deps) {
  return [
    ["GET", "/api/admin/albums", (req, env) => listAlbums(req, env, deps)],
    ["GET", "/api/admin/albums/:slug", (req, env, p) => getAlbum(req, env, deps, p)],
    ["PUT", "/api/admin/albums/:slug", (req, env, p) => updateAlbum(req, env, deps, p)],
    ["DELETE", "/api/admin/albums/:slug", (req, env, p) => deleteAlbum(req, env, deps, p)],
    ["POST", "/api/admin/albums/:slug/cover", (req, env, p) => replaceCover(req, env, deps, p)],
    ["POST", "/api/admin/albums/:slug/thumb", (req, env, p) => replaceThumb(req, env, deps, p)],
    ["POST", "/api/admin/albums/:slug/hide", (req, env, p) => setHidden(req, env, deps, p, true)],
    ["POST", "/api/admin/albums/:slug/unhide", (req, env, p) => setHidden(req, env, deps, p, false)],
  ];
}
