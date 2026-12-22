import { DATA_PATHS, getDecade, normKey } from "./config.js";

export const CATALOG = new Map();
export let ALL_CATALOG = [];

const LIST_SLOT_MAP = {
  "bordawax-top-100": "apple",
  apple: "apple",
  "rolling-stone": "rs",
  rs: "rs",
  "consequence-of-sound": "cos",
  cos: "cos",
  nme: "nme",
};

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
    ranks: { apple: null, rs: null, cos: null, nme: null },
    listCount: 0,
    bordaRaw: { apple: 0, rs: 0, cos: 0, nme: 0 },
    bordaSum: 0,
    consensusScore: 0,
    avgRank: null,
  };
}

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

export function getActiveListAlbums(listKey = "consensus") {
  if (listKey === "apple" || listKey === "rs" || listKey === "cos" || listKey === "nme") {
    return ALL_CATALOG
      .filter((a) => a.ranks[listKey] !== null)
      .sort((a, b) => a.ranks[listKey] - b.ranks[listKey]);
  }

  return [...ALL_CATALOG].sort(
    (a, b) =>
      b.listCount - a.listCount ||
      b.consensusScore - a.consensusScore ||
      (a.avgRank || 999) - (b.avgRank || 999)
  );
}

export function getDisplayRank(album, listKey = "consensus") {
  if (listKey === "apple") return album.ranks.apple;
  if (listKey === "rs") return album.ranks.rs;
  if (listKey === "cos") return album.ranks.cos;
  if (listKey === "nme") return album.ranks.nme;
  return album.consensusScore;
}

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
        list.sort(
          (a, b) =>
            a.listCount - b.listCount ||
            a.consensusScore - b.consensusScore ||
            (b.avgRank || 0) - (a.avgRank || 0)
        );
      } else {
        list.sort((a, b) => (getDisplayRank(b, state.list) || 999) - (getDisplayRank(a, state.list) || 999));
      }
      break;
    case "consensus-desc":
      list.sort(
        (a, b) =>
          b.listCount - a.listCount ||
          b.consensusScore - a.consensusScore ||
          (a.avgRank || 999) - (b.avgRank || 999)
      );
      break;
    case "year-desc":
      list.sort((a, b) => b.year - a.year || b.listCount - a.listCount || b.consensusScore - a.consensusScore);
      break;
    case "year-asc":
      list.sort((a, b) => a.year - b.year || b.listCount - a.listCount || b.consensusScore - a.consensusScore);
      break;
    case "alpha-asc":
      list.sort((a, b) => a.title.localeCompare(b.title));
      break;
    case "artist-asc":
      list.sort((a, b) => a.artist.localeCompare(b.artist) || a.year - b.year);
      break;
    default:
      if (state.list === "consensus") {
        list.sort(
          (a, b) =>
            b.listCount - a.listCount ||
            b.consensusScore - a.consensusScore ||
            (a.avgRank || 999) - (b.avgRank || 999)
        );
      } else {
        list.sort((a, b) => (getDisplayRank(a, state.list) || 999) - (getDisplayRank(b, state.list) || 999));
      }
      break;
  }

  return list;
}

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