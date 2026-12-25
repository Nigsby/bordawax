/**
 * @fileoverview Album cover lookup: a JavaScript port of
 * scripts/bordawax_import/covers.py. Order of preference, based on what worked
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

export function titleOk(collection, title) {
  return norm(collection.replace(EDITION_SUFFIX, "")) === norm(title);
}

function artistOk(name, artist) {
  const a = norm(name);
  const b = norm(artist);
  return Boolean(a) && (a === b || b.includes(a) || a.includes(b));
}

async function itunes(path, params) {
  const data = await getJson(`https://itunes.apple.com/${path}?${new URLSearchParams(params)}`);
  await io.sleep(3000); // iTunes rate-limits aggressively
  return data?.results || [];
}

/**
 * Best strict iTunes match as [artworkUrl, description], or [null, null].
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
      return [hit.artworkUrl100.replaceAll("100x100bb", "1000x1000bb"), `iTunes: ${hit.artistName} - ${hit.collectionName}`];
    }
  }
  return [null, null];
}

/**
 * Downloads the best available cover.
 * @returns {Promise<{ data: Uint8Array, ext: string, width: number, height: number, source: string } | null>}
 */
export async function fetchCover(title, artist, year = null, wikipediaUrl = null) {
  const attempts = [];
  try {
    const [url, desc] = await itunesCover(title, artist, year);
    if (url) attempts.push([url, desc]);
  } catch (err) {
    // network trouble shouldn't stop the Wikipedia fallback
    attempts.push([null, `iTunes lookup failed: ${err?.message || err}`]);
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
    if (ext) return { data, ext, width, height, source: desc };
  }
  return null;
}
