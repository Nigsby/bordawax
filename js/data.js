/**
 * @fileoverview Catalog loading, weighted Borda consensus calculation,
 * and filtering/sorting for the archive.
 */

import { DATA_PATHS, LIST_KEYS, getDecade, normKey } from "./config.js";

/** Lookup map of album entries keyed by slug. */
export const CATALOG = new Map();

/** Flat array mirror of CATALOG for iteration and sorting. */
export let ALL_CATALOG = [];

/** Publication year per internal list slot, read from lists.json. */
export const LIST_YEARS = {};

/** Display name per internal list slot, read from lists.json (e.g. "Rolling Stone Top 100"). */
export const LIST_NAMES = {};

/** Maps external list identifiers in lists.json to internal rank slots. */
const LIST_SLOT_MAP = {
  "bordawax-top-100": "apple",
  apple: "apple",
  "rolling-stone": "rs",
  rs: "rs",
  "consequence-of-sound": "cos",
  cos: "cos",
  nme: "nme",
  "bbc-radio-2": "bbc",
  bbc: "bbc",
  "pitchfork-readers": "pf",
  pf: "pf",
};

/**
 * Builds a normalized catalog entry with default consensus/rank fields.
 * @param {string} slug
 * @param {object} [album]
 * @returns {object}
 */
function createEntry(slug, album = {}) {
  const title = album.title || slug;
  const artist = album.artist || "Unknown Artist";

  return {
    key: slug,
    slug,
    titleKey: normKey(`${title} ${artist}`),
    title,
    artist,
    year: Number(album.year) || 0,
    genre: album.genre || "Uncategorized",
    label: album.label || "Independent",
    note: album.note || "",
    cover: album.cover || null,
    thumb: album.thumb || null,
    version: album.version || 0,
    tracks: Array.isArray(album.tracks) ? album.tracks : null,
    personnel: album.personnel || null,
    // Wikipedia's more specific genres ("Folk rock", "Blues rock"), shown as tags; the broad
    // site genre above is what filters, browse pages and the genre ranking use.
    subgenres: Array.isArray(album.subgenres) ? album.subgenres : [],
    ranks: Object.fromEntries(LIST_KEYS.map((key) => [key, null])),
    listCount: 0,
    bordaRaw: Object.fromEntries(LIST_KEYS.map((key) => [key, 0])),
    bordaSum: 0,
    consensusScore: 0,
    avgRank: null,
  };
}

/**
 * Comparator for consensus rankings with tie-breakers:
 * consensusScore -> listCount -> avgRank -> title.
 * @param {object} a
 * @param {object} b
 * @param {boolean} [descending=false]
 * @returns {number}
 */
export function compareConsensus(a, b, descending = false) {
  const dir = descending ? -1 : 1;
  return (
    dir * (b.consensusScore - a.consensusScore) ||
    dir * (b.listCount - a.listCount) ||
    dir * ((a.avgRank ?? 999) - (b.avgRank ?? 999)) ||
    a.title.localeCompare(b.title)
  );
}

/**
 * Fetches the album catalogue: /api/catalog (the Worker, from D1, with a cover URL per
 * album), or data/albums.json when that fails or isn't JSON (a static preview).
 * @returns {Promise<object>} albums.json-shaped payload
 */
async function fetchAlbums() {
  try {
    const res = await fetch(DATA_PATHS.catalog, { headers: { Accept: "application/json" } });
    if (res.ok && (res.headers.get("Content-Type") || "").includes("application/json")) {
      const payload = await res.json();
      if (payload && typeof payload.albums === "object") return payload;
    }
  } catch (_) {
    // Fall through to the static file
  }
  const res = await fetch(DATA_PATHS.albums);
  if (!res.ok) throw new Error(`Failed to load ${DATA_PATHS.albums} (${res.status})`);
  return res.json();
}

/**
 * Fetches album metadata and source list rankings, hydrating CATALOG and ALL_CATALOG.
 * @param {Record<string, string[]>} [extraLists] ranked slugs for lists not in lists.json
 *   (e.g. { community: [...] } from /api/community); keys must already be in LIST_KEYS
 * @returns {Promise<object[]>}
 */
export async function loadCatalog(extraLists = {}) {
  const [albumsPayload, listsRes] = await Promise.all([fetchAlbums(), fetch(DATA_PATHS.lists)]);
  if (!listsRes.ok) {
    throw new Error(`Failed to load ${DATA_PATHS.lists} (${listsRes.status})`);
  }

  return buildCatalog(albumsPayload, await listsRes.json(), extraLists);
}

/**
 * Hydrates CATALOG and ALL_CATALOG from already-loaded albums.json (or /api/catalog)
 * and lists.json payloads. Shared by the browser (loadCatalog) and the Worker's album pages, so
 * both rank albums identically.
 * @param {object} albumsPayload parsed data/albums.json
 * @param {object} listsPayload parsed data/lists.json
 * @param {Record<string, string[]>} [extraLists] see loadCatalog
 * @returns {object[]}
 */
export function buildCatalog(albumsPayload, listsPayload, extraLists = {}) {
  const albumsObj = albumsPayload?.albums || {};
  const listsObj = listsPayload?.lists || {};

  CATALOG.clear();

  for (const [slug, meta] of Object.entries(albumsObj)) {
    CATALOG.set(slug, createEntry(slug, meta));
  }

  for (const [listKey, listObj] of Object.entries(listsObj)) {
    const slot = LIST_SLOT_MAP[listKey];
    if (!slot || !Array.isArray(listObj?.ranks)) continue;
    if (listObj.year) LIST_YEARS[slot] = listObj.year;
    if (listObj.name) LIST_NAMES[slot] = listObj.name;

    // A ranked album missing from the albums payload (e.g. the static albums.json,
    // which predates later imports) is left out rather than shown as a blank entry.
    listObj.ranks.forEach((slug, idx) => {
      const entry = CATALOG.get(slug);
      if (entry) entry.ranks[slot] = idx + 1;
    });
  }

  for (const [slot, ranks] of Object.entries(extraLists)) {
    if (!LIST_KEYS.includes(slot) || !Array.isArray(ranks)) continue;
    ranks.forEach((slug, idx) => {
      const entry = CATALOG.get(slug);
      if (entry) entry.ranks[slot] = idx + 1;
    });
  }

  ALL_CATALOG = Array.from(CATALOG.values());
  return ALL_CATALOG;
}

/**
 * Recomputes Borda points, list counts, average ranks, and weighted consensus scores
 * across every list in LIST_KEYS. Each #1 earns 100 points down to 1 for #100; the
 * weighted average is scaled by the number of lists (0 to 100 × lists).
 * @param {Record<string, number>} [weights] weight per list key (missing keys = 1.0×)
 * @returns {void}
 */
export function recomputeConsensus(weights = {}) {
  const w = LIST_KEYS.map((key) => Number(weights[key] ?? 1));
  const wSum = w.reduce((sum, v) => sum + v, 0) || 1;

  for (const entry of ALL_CATALOG) {
    const pts = LIST_KEYS.map((key) => (entry.ranks[key] !== null ? 101 - entry.ranks[key] : 0));
    const presentRanks = LIST_KEYS.map((key) => entry.ranks[key]).filter((v) => v !== null);

    entry.listCount = presentRanks.length;
    entry.bordaRaw = Object.fromEntries(LIST_KEYS.map((key, i) => [key, pts[i]]));
    entry.bordaSum = pts.reduce((sum, v) => sum + v, 0);
    entry.consensusScore =
      Math.round((pts.reduce((sum, v, i) => sum + w[i] * v, 0) / wSum) * LIST_KEYS.length * 10) / 10;
    entry.avgRank = presentRanks.length
      ? Math.round((presentRanks.reduce((a, b) => a + b, 0) / presentRanks.length) * 10) / 10
      : null;
  }
}

/**
 * Returns albums for the selected list, capping Unified Consensus to the Top 100.
 * @param {string} listKey
 * @returns {object[]}
 */
export function getActiveListAlbums(listKey) {
  if (listKey === "consensus") {
    return [...ALL_CATALOG]
      .sort((a, b) => compareConsensus(a, b, false))
      .slice(0, 100);
  }
  const mapKey = listKey === "apple" ? "apple" : listKey;
  return ALL_CATALOG.filter((a) => a.ranks[mapKey] !== null);
}

/**
 * Returns the rank or consensus score to display for an album in a given list context.
 * @param {object} album
 * @param {string} [listKey="consensus"]
 * @returns {number | null}
 */
export function getDisplayRank(album, listKey = "consensus") {
  if (LIST_KEYS.includes(listKey)) return album.ranks[listKey];
  return album.consensusScore;
}

/**
 * Filters and sorts the active list according to current UI state.
 * @param {object} state
 * @returns {object[]}
 */
export function getFilteredAlbums(state) {
  const q = state.search.trim().toLowerCase();
  const list = getActiveListAlbums(state.list).filter((a) => {
    if (state.decade !== "all" && getDecade(a.year) !== state.decade) return false;
    if (state.genre !== "all" && a.genre !== state.genre) return false;
    if (q) {
      const hay = `${a.title} ${a.artist} ${a.genre} ${a.year} ${a.label} ${LIST_KEYS.map((key) => a.ranks[key] || "").join(" ")}`.toLowerCase();
      return hay.includes(q);
    }
    return true;
  });

  switch (state.sort) {
    case "rank-desc":
      if (state.list === "consensus") {
        list.sort((a, b) => compareConsensus(a, b, true));
      } else {
        list.sort((a, b) => (getDisplayRank(b, state.list) || 999) - (getDisplayRank(a, state.list) || 999));
      }
      break;
    case "consensus-desc":
      list.sort((a, b) => compareConsensus(a, b, false));
      break;
    case "year-desc":
      list.sort((a, b) => b.year - a.year || compareConsensus(a, b, false));
      break;
    case "year-asc":
      list.sort((a, b) => a.year - b.year || compareConsensus(a, b, false));
      break;
    case "alpha-asc":
      list.sort((a, b) => a.title.localeCompare(b.title));
      break;
    case "artist-asc":
      list.sort((a, b) => a.artist.localeCompare(b.artist) || a.year - b.year);
      break;
    default:
      if (state.list === "consensus") {
        list.sort((a, b) => compareConsensus(a, b, false));
      } else {
        list.sort((a, b) => (getDisplayRank(a, state.list) || 999) - (getDisplayRank(b, state.list) || 999));
      }
      break;
  }

  return list;
}
