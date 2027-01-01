/**
 * @fileoverview Apple (iTunes Search API) album matching, shared by the browser and the
 * Worker. Apple answers 403 to requests from Cloudflare's servers, so lookups run in the
 * browser: the admin's when an import is started (js/account.js) and each visitor's for
 * track previews (js/previews.js). The importer (src/importer/covers.js) uses the same rules,
 * so a match found in either place means the same thing. No DOM or Worker APIs here.
 */

// Singles, EPs, compilations and karaoke/tribute releases are never the album itself.
const BAD_RELEASE = /(?<![\p{L}\p{N}_])(single|ep|best of|greatest hits|very best|live at|tribute|karaoke|instrumental)(?![\p{L}\p{N}_])/iu;
const EDITION_SUFFIX =
  /\s*[([][^)\]]*(remaster|version|edition|deluxe|mix|anniversary|expanded|bonus|mono|stereo|live)[^)\]]*[)\]]\s*$/iu;

const norm = (s) =>
  String(s)
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replaceAll("&", "and")
    .replace(/[^a-z0-9]/g, "");

// iTunes and Wikipedia differ on accents ("Céline"/"Celine") and "+" for "and" ("Flesh + Blood").
const fold = (s) => norm(String(s).normalize("NFD").replace(/\p{M}/gu, "").replace(/\s\+\s/g, " and "));

/** An iTunes collection name is this album: the same title once an edition suffix is dropped. */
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

const releaseYear = (r) => Number.parseInt(String(r.releaseDate || "0").slice(0, 4), 10) || 0;

/** The best strict match among iTunes results: no edition suffix first, then the nearest year. */
export function bestAlbum(candidates, title, artist, year = null) {
  const ok = candidates.filter(
    (r) =>
      (r.wrapperType === undefined || r.wrapperType === null || r.wrapperType === "collection") &&
      r.artworkUrl100 &&
      titleOk(r.collectionName || "", title) &&
      artistOk(r.artistName || "", artist) &&
      !BAD_RELEASE.test(r.collectionName || "")
  );
  const key = (r) => [EDITION_SUFFIX.test(r.collectionName) ? 1 : 0, year ? Math.abs(releaseYear(r) - Number(year)) : 0];
  ok.sort((x, y) => {
    const [a, b] = [key(x), key(y)];
    return a[0] - b[0] || a[1] - b[1];
  });
  return ok[0] || null;
}

/**
 * Finds an album on iTunes: an album search, then the artist's whole catalogue, in the US
 * then GB stores. `getJson(url)` fetches and parses a URL; `wait(ms)` pauses between
 * requests (iTunes rate-limits aggressively).
 * @returns {Promise<{ appleId: string, artworkUrl: string, source: string } | null>}
 */
export async function findAppleAlbum(title, artist, year, { getJson, wait = async () => {} }) {
  const itunes = async (path, params) => {
    const data = await getJson(`https://itunes.apple.com/${path}?${new URLSearchParams(params)}`);
    await wait(3000);
    return data?.results || [];
  };
  for (const country of ["US", "GB"]) {
    let hit = bestAlbum(await itunes("search", { term: `${artist} ${title}`, entity: "album", limit: 50, country }), title, artist, year);
    if (!hit) {
      for (const row of await itunes("search", { term: artist, entity: "musicArtist", limit: 3, country })) {
        if (!artistOk(row.artistName || "", artist)) continue;
        hit = bestAlbum(await itunes("lookup", { id: row.artistId, entity: "album", limit: 200, country }), title, artist, year);
        if (hit) break;
      }
    }
    if (hit) {
      return {
        appleId: hit.collectionId ? String(hit.collectionId) : null,
        artworkUrl: hit.artworkUrl100.replaceAll("100x100bb", "1000x1000bb"),
        source: `iTunes: ${hit.artistName} - ${hit.collectionName}`,
      };
    }
  }
  return null;
}

/** Apple artwork lives on mzstatic.com; anything else sent as an Apple cover is refused. */
export function isAppleArtwork(url) {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && /(^|\.)mzstatic\.com$/.test(u.hostname);
  } catch (_) {
    return false;
  }
}

/**
 * Title for matching: lowercase, accents folded, edition suffixes (" - Remastered 2011",
 * "(Single Version)", "(… Mix)", "(Live 1962)", "[…]") and punctuation removed.
 * @param {string} title
 */
/**
 * A short fingerprint of a track title (FNV-1a of normTitle, hex): the Hard quiz sends this
 * for the track to play, so the browser can find it on Apple's album by title wherever it
 * sits, without the quiz naming the answer outright.
 * @param {string} title
 * @returns {string}
 */
export function titleKey(title) {
  let h = 0x811c9dc5;
  for (const ch of normTitle(title)) h = Math.imul(h ^ ch.codePointAt(0), 0x01000193) >>> 0;
  return h.toString(16).padStart(8, "0");
}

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

/** Apple's tracks for an album (GB store first, then US), via `getJson(url)`. */
export async function appleTracks(appleId, getJson) {
  const lookup = async (country) =>
    (await getJson(`https://itunes.apple.com/lookup?id=${encodeURIComponent(appleId)}&entity=song&country=${country}`))?.results || [];
  let results = await lookup("GB");
  if (!results.some((r) => r.wrapperType === "track")) results = await lookup("US");
  return results;
}
