/**
 * @fileoverview GET /api/albums/:slug/previews: what a page needs to show Apple Music
 * previews for an album: the Apple album (albums.apple_id, the iTunes collectionId matched by
 * the importer or scripts/backfill_apple_ids.mjs), our track titles and "Listen on" links.
 * Apple answers 403 to Cloudflare's servers, so the browser fetches Apple's track list itself
 * and matches it to ours (js/previews.js, with the rules in js/apple-match.js).
 */

import { loadCatalogPayload } from "./catalog-db.js";
import { HttpError, json } from "./http.js";

export { matchPreviews, normTitle } from "../js/apple-match.js";

/** GET /api/albums/:slug/previews */
export async function getAlbumPreviews(request, env, { slug }) {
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
  if (!row?.apple_id) return json({ appleUrl: `https://music.apple.com/search?term=${term}`, spotifyUrl, titles: [] }, 200, headers);
  const titles = JSON.parse(row.tracks_json || "[]").map((t) => t.title);
  return json({ appleId: row.apple_id, appleUrl: `https://music.apple.com/album/${row.apple_id}`, spotifyUrl, titles }, 200, headers);
}
