/**
 * @fileoverview Album cover lookup (first ported from the retired Python importer).
 * Order of preference, based on what worked
 * when the original covers were fetched:
 * 1. iTunes artist catalogue, strict title + artist match, original release preferred
 *    (1000x1000 artwork). Singles, EPs, compilations and karaoke/tribute releases are excluded.
 *    The rules live in js/apple-match.js; in the Worker the match comes from the admin's
 *    browser (Apple refuses Cloudflare's servers), locally the importer searches itself.
 * 2. The Wikipedia album infobox image (typically the original sleeve).
 */

import { artistOk, findAppleAlbum, isAppleArtwork, titleOk } from "../../js/apple-match.js";
import { imageInfo } from "./image.js";
import { get, getJson, io } from "./wikipedia.js";

export { artistOk, titleOk };

/**
 * Best strict iTunes match as [artworkUrl, description, collectionId], or [null, null, null].
 * The collectionId (as a string) is stored as albums.apple_id for Apple Music previews.
 * Apple refuses requests from Cloudflare's servers, so the Worker importer normally gets this
 * from the admin's browser instead (see fetchCover's `apple`); scripts run locally use it.
 * @param {string} title
 * @param {string} artist
 * @param {number | null} [year]
 */
export async function itunesCover(title, artist, year = null) {
  const hit = await findAppleAlbum(title, artist, year, { getJson, wait: (ms) => io.sleep(ms) });
  return hit ? [hit.artworkUrl, hit.source, hit.appleId] : [null, null, null];
}

/** Width of the cover thumbnails used in the archive grid, tables and list pages. */
export const THUMB_SIZE = 250;

/**
 * URL of a THUMB_SIZE version of a cover from the same source, or null:
 * iTunes artwork comes in any size, and Wikimedia serves "<n>px-" thumbnails.
 * @param {string} url
 * @returns {string | null}
 */
export function thumbUrl(url) {
  if (url.includes("1000x1000bb")) return url.replaceAll("1000x1000bb", `${THUMB_SIZE}x${THUMB_SIZE}bb`);
  // Wikimedia URLs from the imageinfo API carry a tracking query string.
  const m = url.split("?")[0].match(/^(https:\/\/upload\.wikimedia\.org\/wikipedia\/[^/]+)\/(?!thumb\/)([0-9a-f]\/[0-9a-f]{2})\/([^/]+)$/);
  return m ? `${m[1]}/thumb/${m[2]}/${m[3]}/${THUMB_SIZE}px-${m[3]}` : null;
}

async function fetchThumb(url, width) {
  // Covers this small are used as their own thumbnail.
  if (!width || width <= THUMB_SIZE) return null;
  const src = thumbUrl(url);
  if (!src) return null;
  try {
    const data = await get(src);
    const { ext, width: w, height: h } = imageInfo(data);
    return ext ? { data, ext, width: w, height: h } : null;
  } catch (_) {
    return null;
  }
}

/**
 * Downloads the best available cover, plus a THUMB_SIZE thumbnail when the source has one
 * (`thumb` is null when the cover is small enough to use as it is, or no thumbnail came back).
 * `appleId` is the strict iTunes album match, kept even when the cover itself came from Wikipedia.
 * `itunesNote` says why iTunes gave no cover when it fell back to Wikipedia (null when iTunes was used).
 * @returns {Promise<{ data: Uint8Array, ext: string, width: number, height: number, source: string, thumb: object | null, appleId: string | null, itunesNote: string | null } | null>}
 */
export async function fetchCover(title, artist, year = null, wikipediaUrl = null, apple = undefined) {
  const attempts = [];
  let appleId = null;
  // Why iTunes gave no cover ("no match" or the error), reported when the import falls back.
  let itunesNote = null;
  if (apple !== undefined) {
    // Looked up in the admin's browser: { appleId, artworkUrl, source }, or null for no match.
    if (apple?.artworkUrl && isAppleArtwork(apple.artworkUrl)) {
      appleId = /^\d{5,15}$/.test(String(apple.appleId || "")) ? String(apple.appleId) : null;
      attempts.push([apple.artworkUrl, String(apple.source || "iTunes").slice(0, 200)]);
      itunesNote = "the Apple cover could not be downloaded";
    } else {
      itunesNote = apple?.error ? `iTunes lookup failed in the browser: ${String(apple.error).slice(0, 200)}` : "no matching iTunes album";
    }
  }
  for (let attempt = 0; apple === undefined && attempt < 2 && !appleId; attempt++) {
    try {
      const [url, desc, id] = await itunesCover(title, artist, year);
      appleId = id ?? null;
      itunesNote = url ? null : "no matching iTunes album";
      if (url) attempts.push([url, desc]);
      break;
    } catch (err) {
      // network trouble shouldn't stop the Wikipedia fallback; try iTunes once more first
      itunesNote = `iTunes lookup failed: ${err?.message || err}`;
      if (attempt === 0) await io.sleep(5000);
    }
  }
  if (wikipediaUrl) attempts.push([wikipediaUrl, `Wikipedia: ${wikipediaUrl.split("/").pop()}`]);

  for (const [url, desc] of attempts) {
    if (!url) continue;
    let data;
    try {
      data = await get(url);
    } catch (_) {
      continue;
    }
    const { ext, width, height } = imageInfo(data);
    // The note explains a fall back to Wikipedia; an Apple cover needs none.
    const note = desc.startsWith("iTunes") ? null : itunesNote;
    if (ext) return { data, ext, width, height, source: desc, thumb: await fetchThumb(url, width), appleId, itunesNote: note };
  }
  return null;
}
