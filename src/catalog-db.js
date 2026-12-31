/**
 * @fileoverview The album catalogue in D1 (`albums` table, covers in the R2
 * bucket behind env.COVERS). Shared by the API, the server-rendered pages and the
 * import queue consumer. While the table is empty (or missing, before migration
 * 0004 is applied) everything falls back to the static data/albums.json and
 * data/tracks/*.json files, so deploy order can't leave the site without albums.
 * Cached per Worker isolate for a minute; invalidateCatalog() drops the cache
 * after an import.
 */

const CACHE_MS = 60_000;
let cached = null;
let cachedAt = 0;

/** Public URL of an R2 cover key ("covers/ab12.jpg" -> "/media/covers/ab12.jpg"), or null. */
export function coverUrl(key) {
  return key ? `/media/${key}` : null;
}

async function readAsset(env, path) {
  const res = await env.ASSETS.fetch(`https://assets.local/${path}`);
  if (!res.ok) throw new Error(`Could not read ${path} (${res.status})`);
  return res.json();
}

async function albumRows(env) {
  try {
    const { results } = await env.DB.prepare(
      "SELECT slug, title, artist, year, genre, label, note, cover_key, thumb_key, subgenres_json, hidden, updated_at FROM albums ORDER BY slug"
    ).all();
    return results || [];
  } catch (err) {
    console.warn("albums table unavailable, using data/albums.json:", err?.message);
    return [];
  }
}

const isoDate = (ms) => new Date(ms).toISOString().slice(0, 10);

/**
 * The visible catalogue in the albums.json shape, plus `cover` and `thumb` (250 px) URLs per album:
 * { source: "d1" | "static", updated, albums: { <slug>: { title, artist, year, genre, label, note, cover, thumb } } }.
 * @param {object} env
 * @returns {Promise<{ source: string, updated: string | null, albums: Record<string, object> }>}
 */
export async function loadCatalogPayload(env) {
  if (cached && Date.now() - cachedAt < CACHE_MS) return cached;
  const rows = await albumRows(env);
  let payload;
  if (rows.length) {
    const albums = {};
    let latest = 0;
    for (const r of rows) {
      latest = Math.max(latest, r.updated_at || 0);
      if (r.hidden) continue;
      albums[r.slug] = {
        title: r.title,
        artist: r.artist,
        year: r.year,
        genre: r.genre,
        label: r.label,
        note: r.note,
        cover: coverUrl(r.cover_key),
        thumb: coverUrl(r.thumb_key),
        version: r.updated_at || 0, // lets browsers drop cached details after an edit
      };
      const subgenres = displaySubgenres(r.subgenres_json, r.genre);
      if (subgenres.length) albums[r.slug].subgenres = subgenres;
    }
    payload = { source: "d1", updated: latest ? isoDate(latest) : null, albums };
  } else {
    const doc = await readAsset(env, "data/albums.json");
    const albums = {};
    for (const [slug, meta] of Object.entries(doc?.albums || {})) albums[slug] = { ...meta, cover: null, thumb: null };
    payload = { source: "static", updated: doc?.updated || null, albums };
  }
  cached = payload;
  cachedAt = Date.now();
  return payload;
}

/**
 * An album's Wikipedia genres to show as tags: the stored list without any that only repeat
 * its site genre ("Pop" on a Pop album, "Soul" on R&B/Soul), at most four.
 * @param {string | null} json albums.subgenres_json
 * @param {string} siteGenre
 * @returns {string[]}
 */
export function displaySubgenres(json, siteGenre) {
  let list;
  try {
    list = JSON.parse(json || "[]");
  } catch (_) {
    return [];
  }
  if (!Array.isArray(list)) return [];
  const key = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, "");
  const site = new Set(String(siteGenre || "").split("/").map(key).concat(key(siteGenre)));
  return list.filter((g) => typeof g === "string" && g && !site.has(key(g)) && !site.has(key(g).replace(/music$/, ""))).slice(0, 4);
}

/** Drops this isolate's cached catalogue (other isolates refresh within a minute). */
export function invalidateCatalog() {
  cached = null;
  cachedAt = 0;
}

/**
 * Track listing and credits for an album, in the data/tracks/<slug>.json shape
 * ({ slug, source, tracks, personnel }), or null for unknown or hidden albums.
 * @param {object} env
 * @param {string} slug
 * @returns {Promise<object | null>}
 */
export async function loadAlbumDetails(env, slug) {
  const payload = await loadCatalogPayload(env);
  if (!Object.hasOwn(payload.albums, slug)) return null;
  if (payload.source === "static") {
    try {
      return await readAsset(env, `data/tracks/${slug}.json`);
    } catch (_) {
      return null;
    }
  }
  const row = await env.DB.prepare("SELECT slug, track_source, tracks_json, personnel_json FROM albums WHERE slug = ? AND hidden = 0")
    .bind(slug)
    .first();
  if (!row) return null;
  return {
    slug: row.slug,
    source: row.track_source,
    tracks: JSON.parse(row.tracks_json || "[]"),
    personnel: row.personnel_json ? JSON.parse(row.personnel_json) : null,
  };
}

/**
 * Prepared statement inserting (or updating) one album row. `hidden` and
 * `created_at` are kept on existing rows.
 * @param {object} env
 * @param {object} album { slug, title, artist, year, genre, label, note, cover: { key, width, height, source, thumbKey } | null, details: { source, tracks, personnel }, appleId?: string | null }
 * A null appleId keeps an existing row's Apple Music match.
 * @returns {D1PreparedStatement}
 */
export function upsertAlbumStatement(env, album) {
  const now = Date.now();
  return env.DB.prepare(
    `INSERT INTO albums (slug, title, artist, year, genre, label, note, cover_key, cover_width, cover_height, cover_source,
                         thumb_key, tracks_json, personnel_json, track_source, apple_id, subgenres_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(slug) DO UPDATE SET title = excluded.title, artist = excluded.artist, year = excluded.year,
       genre = excluded.genre, label = excluded.label, note = excluded.note, cover_key = excluded.cover_key,
       cover_width = excluded.cover_width, cover_height = excluded.cover_height, cover_source = excluded.cover_source,
       thumb_key = excluded.thumb_key, tracks_json = excluded.tracks_json, personnel_json = excluded.personnel_json, track_source = excluded.track_source,
       apple_id = COALESCE(excluded.apple_id, albums.apple_id),
       subgenres_json = COALESCE(excluded.subgenres_json, albums.subgenres_json), updated_at = excluded.updated_at`
  ).bind(
    album.slug,
    album.title,
    album.artist,
    album.year ?? null,
    album.genre ?? null,
    album.label ?? null,
    album.note ?? null,
    album.cover?.key ?? null,
    album.cover?.width ?? null,
    album.cover?.height ?? null,
    album.cover?.source ?? null,
    album.cover?.thumbKey ?? null,
    JSON.stringify(album.details?.tracks || []),
    album.details?.personnel ? JSON.stringify(album.details.personnel) : null,
    album.details?.source ?? null,
    album.appleId ?? null,
    Array.isArray(album.subgenres) ? JSON.stringify(album.subgenres) : null,
    now,
    now
  );
}

/**
 * Handles GET/HEAD /media/covers/<hash>.<ext> from R2. Keys are content-hashed, so
 * responses are immutable and cached for a year.
 * @param {Request} request
 * @param {object} env
 * @returns {Promise<Response>}
 */
export async function handleMedia(request, env) {
  const url = new URL(request.url);
  const match = url.pathname.match(/^\/media\/(covers\/[0-9a-f]{16}\.(?:jpg|png))$/);
  const notFound = () => new Response("Not found", { status: 404, headers: { "Content-Type": "text/plain", "Cache-Control": "public, max-age=60" } });
  if (!match || !env.COVERS) return notFound();
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
  }
  const key = match[1];
  const object = request.method === "HEAD" ? await env.COVERS.head(key) : await env.COVERS.get(key);
  if (!object) return notFound();
  const headers = new Headers();
  object.writeHttpMetadata?.(headers);
  if (!headers.has("Content-Type")) headers.set("Content-Type", key.endsWith(".png") ? "image/png" : "image/jpeg");
  headers.set("Cache-Control", "public, max-age=31536000, immutable");
  headers.set("ETag", object.httpEtag);
  headers.set("Content-Length", String(object.size));
  const ifNoneMatch = request.headers.get("If-None-Match");
  if (ifNoneMatch && ifNoneMatch.split(",").some((t) => t.trim() === object.httpEtag || t.trim() === "*")) {
    headers.delete("Content-Length");
    return new Response(null, { status: 304, headers });
  }
  return new Response(request.method === "HEAD" ? null : object.body, { status: 200, headers });
}
