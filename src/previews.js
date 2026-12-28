/**
 * @fileoverview GET /api/albums/:slug/previews: Apple Music 30-second previews for an
 * album's tracklist, plus "Listen on" links. albums.apple_id is the iTunes collectionId
 * (matched by the importer or scripts/backfill_apple_ids.mjs). Apple's track list is
 * cached for 24 h with the Workers Cache API; Apple being down never breaks the page.
 */

import { loadCatalogPayload } from "./catalog-db.js";
import { HttpError, json } from "./http.js";

const LOOKUP_TTL = 24 * 60 * 60;

/**
 * Title for matching: lowercase, accents folded, edition suffixes (" - Remastered 2011",
 * "(Single Version)", "(… Mix)", "(Live 1962)", "[…]") and punctuation removed.
 * @param {string} title
 */
export function normTitle(title) {
  return String(title || "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\s+-\s+.*\b(remaster|remastered|version|mix|edit|mono|stereo|live|demo)\b.*$/, "")
    .replace(/\s*\[[^\]]*\]/g, "")
    .replace(/\s*\([^)]*\b(remaster|remastered|version|mix|edit|mono|stereo|live)\b[^)]*\)/g, "")
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** Loosely the same title: one contains the other, or most words are shared. */
function similar(a, b) {
  if (!a || !b) return false;
  if (a.includes(b) || b.includes(a)) return true;
  const wa = new Set(a.split(" "));
  const wb = b.split(" ");
  const shared = wb.filter((w) => wa.has(w)).length;
  return shared / Math.max(wa.size, wb.length) >= 0.5;
}

/**
 * Preview URL (or null) for each of our tracks, matched by normalised title, falling back
 * to the same position when both lists are the same length and the titles are similar.
 * @param {{ title: string }[]} ours
 * @param {object[]} appleTracks iTunes lookup results with wrapperType "track"
 * @returns {(string | null)[]}
 */
export function matchPreviews(ours, appleTracks) {
  const apple = appleTracks
    .filter((t) => t.wrapperType === "track")
    .sort((a, b) => (a.discNumber || 1) - (b.discNumber || 1) || (a.trackNumber || 0) - (b.trackNumber || 0));
  const byTitle = new Map();
  for (const t of apple) {
    const key = normTitle(t.trackName);
    if (t.previewUrl && !byTitle.has(key)) byTitle.set(key, t.previewUrl);
  }
  return ours.map((track, i) => {
    const key = normTitle(track.title);
    if (byTitle.has(key)) return byTitle.get(key);
    const same = apple.length === ours.length ? apple[i] : null;
    return same?.previewUrl && similar(key, normTitle(same.trackName)) ? same.previewUrl : null;
  });
}

async function lookup(appleId, country) {
  const url = `https://itunes.apple.com/lookup?id=${encodeURIComponent(appleId)}&entity=song&country=${country}`;
  const res = await fetch(url, { headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(`iTunes lookup ${res.status}`);
  return (await res.json())?.results || [];
}

/** Apple's album + tracks for an apple_id, GB first then US; cached for 24 h. */
async function appleAlbum(appleId, ctx) {
  const cache = globalThis.caches?.default;
  const cacheKey = new Request(`https://bordawax.com/__apple-lookup/${appleId}`);
  const hit = cache ? await cache.match(cacheKey) : null;
  if (hit) return hit.json();
  let results = await lookup(appleId, "GB");
  if (!results.some((r) => r.wrapperType === "track")) results = await lookup(appleId, "US");
  const album = {
    collectionViewUrl: results.find((r) => r.wrapperType === "collection")?.collectionViewUrl || null,
    tracks: results
      .filter((r) => r.wrapperType === "track")
      .map(({ wrapperType, trackName, trackNumber, discNumber, previewUrl }) => ({ wrapperType, trackName, trackNumber, discNumber, previewUrl })),
  };
  if (cache && album.tracks.length) {
    const put = cache.put(cacheKey, new Response(JSON.stringify(album), { headers: { "Cache-Control": `public, max-age=${LOOKUP_TTL}` } }));
    ctx?.waitUntil ? ctx.waitUntil(put) : await put;
  }
  return album;
}

/** GET /api/albums/:slug/previews */
export async function getAlbumPreviews(request, env, { slug }, ctx) {
  const payload = await loadCatalogPayload(env);
  const album = Object.hasOwn(payload.albums, slug) ? payload.albums[slug] : null;
  if (!album) throw new HttpError(404, "Album not found");
  const term = encodeURIComponent(`${album.title} ${album.artist}`);
  const spotifyUrl = `https://open.spotify.com/search/${term}`;
  const headers = { "Cache-Control": "public, max-age=3600" };
  const row =
    payload.source === "static"
      ? null
      : await env.DB.prepare("SELECT apple_id, tracks_json FROM albums WHERE slug = ? AND hidden = 0").bind(slug).first();
  // Not matched to an Apple album: the links still work, as searches.
  if (!row?.apple_id) return json({ appleUrl: `https://music.apple.com/search?term=${term}`, spotifyUrl, previews: [] }, 200, headers);
  const fallbackUrl = `https://music.apple.com/album/${row.apple_id}`;
  try {
    const apple = await appleAlbum(row.apple_id, ctx);
    const previews = matchPreviews(JSON.parse(row.tracks_json || "[]"), apple.tracks);
    return json({ appleId: row.apple_id, appleUrl: apple.collectionViewUrl || fallbackUrl, spotifyUrl, previews }, 200, headers);
  } catch (err) {
    console.log(`Apple previews for ${slug} failed: ${err?.message || err}`);
    return json({ appleId: row.apple_id, appleUrl: fallbackUrl, spotifyUrl, previews: [] }, 200, { "Cache-Control": "public, max-age=300" });
  }
}
