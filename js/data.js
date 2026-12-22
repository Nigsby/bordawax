/**
 * @fileoverview Catalog loading, weighted Borda consensus calculation,
 * filtering/sorting, and JSON/CSV export helpers for the archive.
 */

import { DATA_PATHS, getDecade, normKey } from "./config.js";

/** Lookup map of album entries keyed by slug. */
export const CATALOG = new Map();

/** Flat array mirror of CATALOG for iteration and sorting. */
export let ALL_CATALOG = [];

/** Maps external list identifiers in lists.json to internal rank slots. */
const LIST_SLOT_MAP = {
  "bordawax-top-100": "apple",
  apple: "apple",
  "rolling-stone": "rs",
  rs: "rs",
  "consequence-of-sound": "cos",
  cos: "cos",
  nme: "nme",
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
    tracks: Array.isArray(album.tracks) ? album.tracks : null,
    personnel: album.personnel || null,
    ranks: { apple: null, rs: null, cos: null, nme: null },
    listCount: 0,
    bordaRaw: { apple: 0, rs: 0, cos: 0, nme: 0 },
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
function compareConsensus(a, b, descending = false) {
  const dir = descending ? -1 : 1;
  return (
    dir * (b.consensusScore - a.consensusScore) ||
    dir * (b.listCount - a.listCount) ||
    dir * ((a.avgRank ?? 999) - (b.avgRank ?? 999)) ||
    a.title.localeCompare(b.title)
  );
}

/**
 * Fetches album metadata and source list rankings, hydrating CATALOG and ALL_CATALOG.
 * @returns {Promise<object[]>}
 */
export async function loadCatalog() {
  const [albumsRes, listsRes] = await Promise.all([
    fetch(DATA_PATHS.albums),
    fetch(DATA_PATHS.lists),
  ]);

  if (!albumsRes.ok) {
    throw new Error(`Failed to load ${DATA_PATHS.albums} (${albumsRes.status})`);
  }
  if (!listsRes.ok) {
    throw new Error(`Failed to load ${DATA_PATHS.lists} (${listsRes.status})`);
  }

  const albumsPayload = await albumsRes.json();
  const listsPayload = await listsRes.json();

  const albumsObj = albumsPayload?.albums || {};
  const listsObj = listsPayload?.lists || {};

  CATALOG.clear();

  for (const [slug, meta] of Object.entries(albumsObj)) {
    CATALOG.set(slug, createEntry(slug, meta));
  }

  for (const [listKey, listObj] of Object.entries(listsObj)) {
    const slot = LIST_SLOT_MAP[listKey];
    if (!slot || !Array.isArray(listObj?.ranks)) continue;

    listObj.ranks.forEach((slug, idx) => {
      let entry = CATALOG.get(slug);
      if (!entry) {
        entry = createEntry(slug);
        CATALOG.set(slug, entry);
      }
      entry.ranks[slot] = idx + 1;
    });
  }

  ALL_CATALOG = Array.from(CATALOG.values());
  return ALL_CATALOG;
}

/**
 * Recomputes Borda points, list counts, average ranks, and weighted consensus scores.
 * @param {{ am?: number, rs?: number, cos?: number, nme?: number }} [weights]
 * @returns {void}
 */
export function recomputeConsensus(weights = { am: 1, rs: 1, cos: 1, nme: 1 }) {
  const wAM = Number(weights.am ?? 1);
  const wRS = Number(weights.rs ?? 1);
  const wCoS = Number(weights.cos ?? 1);
  const wNME = Number(weights.nme ?? 1);
  const wSum = wAM + wRS + wCoS + wNME || 1;

  for (const entry of ALL_CATALOG) {
    const ptsAM = entry.ranks.apple !== null ? 101 - entry.ranks.apple : 0;
    const ptsRS = entry.ranks.rs !== null ? 101 - entry.ranks.rs : 0;
    const ptsCoS = entry.ranks.cos !== null ? 101 - entry.ranks.cos : 0;
    const ptsNME = entry.ranks.nme !== null ? 101 - entry.ranks.nme : 0;

    const presentRanks = [
      entry.ranks.apple,
      entry.ranks.rs,
      entry.ranks.cos,
      entry.ranks.nme,
    ].filter((v) => v !== null);

    entry.listCount = presentRanks.length;
    entry.bordaRaw = { apple: ptsAM, rs: ptsRS, cos: ptsCoS, nme: ptsNME };
    entry.bordaSum = ptsAM + ptsRS + ptsCoS + ptsNME;
    entry.consensusScore =
      Math.round(((wAM * ptsAM + wRS * ptsRS + wCoS * ptsCoS + wNME * ptsNME) / wSum) * 4 * 10) / 10;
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
  if (listKey === "apple") return album.ranks.apple;
  if (listKey === "rs") return album.ranks.rs;
  if (listKey === "cos") return album.ranks.cos;
  if (listKey === "nme") return album.ranks.nme;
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
      const hay = `${a.title} ${a.artist} ${a.genre} ${a.year} ${a.label} ${a.ranks.apple || ""} ${a.ranks.rs || ""} ${a.ranks.cos || ""} ${a.ranks.nme || ""}`.toLowerCase();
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

/**
 * Formats records for JSON/CSV export from either a single list or the unified consensus.
 * @param {string} listKey
 * @returns {object[]}
 */
export function formatExportRecords(listKey) {
  const source = listKey === "unified" ? getActiveListAlbums("consensus") : getActiveListAlbums(listKey);
  return source.map((a, idx) => ({
    position: idx + 1,
    slug: a.slug,
    title: a.title,
    artist: a.artist,
    year: a.year,
    decade: getDecade(a.year),
    genre: a.genre,
    label: a.label,
    apple_music_rank: a.ranks.apple ?? "",
    rolling_stone_rank: a.ranks.rs ?? "",
    cos_rank: a.ranks.cos ?? "",
    nme_rank: a.ranks.nme ?? "",
    list_count: a.listCount,
    avg_rank: a.avgRank ?? "",
    consensus_score: a.consensusScore,
    note: a.note,
  }));
}

/**
 * Serializes export records into RFC-4180-style CSV text.
 * @param {string} listKey
 * @returns {string}
 */
export function generateCSV(listKey) {
  const records = formatExportRecords(listKey);
  const headers = [
    "position",
    "slug",
    "title",
    "artist",
    "year",
    "decade",
    "genre",
    "label",
    "apple_music_rank",
    "rolling_stone_rank",
    "cos_rank",
    "nme_rank",
    "list_count",
    "avg_rank",
    "consensus_score",
    "note",
  ];
  const escapeCell = (val) => `"${String(val).replace(/"/g, '""')}"`;
  const rows = records.map((r) => headers.map((h) => escapeCell(r[h])).join(","));
  return [headers.join(","), ...rows].join("\n");
}