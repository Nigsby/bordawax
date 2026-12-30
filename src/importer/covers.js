/**
 * @fileoverview Album cover lookup (first ported from the retired Python importer).
 * Order of preference, based on what worked
 * when the original covers were fetched:
 * 1. iTunes artist catalogue, strict title + artist match, original release preferred
 *    (1000x1000 artwork). Singles, EPs, compilations and karaoke/tribute releases are excluded.
 * 2. The Wikipedia album infobox image (typically the original sleeve).
 */

import { imageInfo } from "./image.js";
import { pyInt, re } from "./py.js";
import { get, getJson, io, norm } from "./wikipedia.js";

const BAD_RELEASE = re("\\b(single|ep|best of|greatest hits|very best|live at|tribute|karaoke|instrumental)\\b", "i");
const EDITION_SUFFIX = re(
  "\\s*[\\(\\[][^\\)\\]]*(remaster|version|edition|deluxe|mix|anniversary|expanded|bonus|mono|stereo|live)[^\\)\\]]*[\\)\\]]\\s*$",
  "i"
);

// iTunes and Wikipedia differ on accents ("Céline"/"Celine") and "+" for "and" ("Flesh + Blood").
const fold = (s) => norm(String(s).normalize("NFD").replace(/\p{M}/gu, "").replace(/\s\+\s/g, " and "));

export function titleOk(collection, title) {
  const c = fold(collection.replace(EDITION_SUFFIX, ""));
  // A title shortened with "..." ("The Idler Wheel...") matches the full title it starts.
  const short = /(?:\.{3}|…)\s*$/.test(title) ? fold(title.replace(/(?:\.{3}|…)\s*$/, "")) : null;
  return c === fold(title) || (short !== null && short.length >= 8 && c.startsWith(short));
}

export function artistOk(name, artist) {
  const a = fold(name);
  const b = fold(artist);
  return Boolean(a) && (a === b || b.includes(a) || a.includes(b));
}

async function itunes(path, params) {
  const data = await getJson(`https://itunes.apple.com/${path}?${new URLSearchParams(params)}`);
  await io.sleep(3000); // iTunes rate-limits aggressively
  return data?.results || [];
}

/**
 * Best strict iTunes match as [artworkUrl, description, collectionId], or [null, null, null].
 * The collectionId (as a string) is stored as albums.apple_id for Apple Music previews.
 * @param {string} title
 * @param {string} artist
 * @param {number | null} [year]
 */
export async function itunesCover(title, artist, year = null) {
  const releaseYear = (r) => pyInt((r.releaseDate || "0").slice(0, 4) || 0);
  const best = (candidates) => {
    const ok = candidates.filter(
      (r) =>
        (r.wrapperType === undefined || r.wrapperType === null || r.wrapperType === "collection") &&
        r.artworkUrl100 &&
        titleOk(r.collectionName || "", title) &&
        artistOk(r.artistName || "", artist) &&
        !BAD_RELEASE.test(r.collectionName || "")
    );
    const key = (r) => [EDITION_SUFFIX.test(r.collectionName) ? 1 : 0, year ? Math.abs(releaseYear(r) - pyInt(year || 0)) : 0];
    ok.sort((x, y) => {
      const [a, b] = [key(x), key(y)];
      return a[0] - b[0] || a[1] - b[1];
    });
    return ok.length ? ok[0] : null;
  };

  for (const country of ["US", "GB"]) {
    let hit = best(await itunes("search", { term: `${artist} ${title}`, entity: "album", limit: 50, country }));
    if (!hit) {
      for (const artistRow of await itunes("search", { term: artist, entity: "musicArtist", limit: 3, country })) {
        if (!artistOk(artistRow.artistName || "", artist)) continue;
        hit = best(await itunes("lookup", { id: artistRow.artistId, entity: "album", limit: 200, country }));
        if (hit) break;
      }
    }
    if (hit) {
      return [hit.artworkUrl100.replaceAll("100x100bb", "1000x1000bb"), `iTunes: ${hit.artistName} - ${hit.collectionName}`, hit.collectionId ? String(hit.collectionId) : null];
    }
  }
  return [null, null, null];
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
export async function fetchCover(title, artist, year = null, wikipediaUrl = null) {
  const attempts = [];
  let appleId = null;
  // Why iTunes gave no cover ("no match" or the error), reported when the import falls back.
  let itunesNote = null;
  for (let attempt = 0; attempt < 2 && !appleId; attempt++) {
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
    if (ext) return { data, ext, width, height, source: desc, thumb: await fetchThumb(url, width), appleId, itunesNote };
  }
  return null;
}
