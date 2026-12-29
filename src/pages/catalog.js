/**
 * @fileoverview Album catalogue for server-rendered pages. Reuses the archive's
 * own ranking code (js/data.js, js/config.js) so an album page always shows the
 * same consensus rank and score as the archive with default weights. Albums come
 * from D1 (see ../catalog-db.js, which falls back to data/albums.json while the
 * table is empty); the source lists stay in data/lists.json. Cached per Worker
 * isolate for a minute, and rebuilt whenever the album catalogue is reloaded.
 */

import { LIST_KEYS, LIST_META, defaultWeights, enableList } from "../../js/config.js";
import { ALL_CATALOG, CATALOG, LIST_NAMES, LIST_YEARS, buildCatalog, compareConsensus, getActiveListAlbums, recomputeConsensus } from "../../js/data.js";
import { getVerifiedCoverUrl } from "../../js/art.js";
import { loadCatalogPayload } from "../catalog-db.js";

const CACHE_MS = 60_000;
let cached = null;
let cachedAt = 0;

async function readAsset(env, path) {
  const res = await env.ASSETS.fetch(`https://assets.local/${path}`);
  if (!res.ok) throw new Error(`Could not read ${path} (${res.status})`);
  return res.json();
}

/** Latest published Community ranking (album slugs, best first), or [] when unpublished. */
async function communityRanks(env) {
  try {
    const row = await env.DB.prepare("SELECT ranks_json FROM community_snapshot ORDER BY id DESC LIMIT 1").first();
    const ranks = row ? JSON.parse(row.ranks_json) : [];
    return Array.isArray(ranks) ? ranks : [];
  } catch (_) {
    return [];
  }
}

/**
 * Loads (or reuses) the ranked catalogue.
 * @param {object} env
 * @returns {Promise<{ albums: Set<string>, top: object[], rankBySlug: Map<string, number>, updated: string | null, communityPublished: boolean }>}
 */
export async function loadSiteCatalog(env) {
  const albumsPayload = await loadCatalogPayload(env);
  if (cached && cached.albumsPayload === albumsPayload && Date.now() - cachedAt < CACHE_MS) return cached;
  const [listsPayload, community] = await Promise.all([
    readAsset(env, "data/lists.json"),
    communityRanks(env),
  ]);
  // Matches the archive: the Community list joins the consensus once it's published.
  if (community.length) enableList("community");
  buildCatalog(albumsPayload, listsPayload, community.length ? { community } : {});
  recomputeConsensus(defaultWeights());
  const top = getActiveListAlbums("consensus");
  cached = {
    albumsPayload,
    albums: new Set(Object.keys(albumsPayload?.albums || {})),
    top,
    rankBySlug: new Map(top.map((a, i) => [a.slug, i + 1])),
    updated: albumsPayload?.updated || null,
    communityPublished: community.length > 0,
  };
  cachedAt = Date.now();
  return cached;
}

/** Public cover path for an album: its R2 cover when it has one, else the verified static file. */
export function coverPath(album) {
  return getVerifiedCoverUrl(album).replace(/^\.\//, "/") || "";
}

/** Small (250 px) cover for list rows and album links, falling back to the full cover. */
export function thumbPath(album) {
  return album?.thumb || coverPath(album);
}

/**
 * Everything an album page needs, or null for an unknown slug.
 * @param {object} env
 * @param {string} slug
 * @returns {Promise<object | null>}
 */
export async function getAlbumView(env, slug) {
  const site = await loadSiteCatalog(env);
  if (!site.albums.has(slug)) return null;
  const album = CATALOG.get(slug);
  const rank = site.rankBySlug.get(slug) || null;
  const lists = LIST_KEYS.filter((key) => key !== "community" || site.communityPublished).map((key) => ({
    key,
    name: LIST_META[key]?.name || key,
    short: LIST_META[key]?.short || key,
    year: LIST_YEARS[key] || null,
    rank: album.ranks[key],
  }));
  const byArtist = ALL_CATALOG.filter((a) => a.artist === album.artist && a.slug !== slug && site.albums.has(a.slug)).sort(
    (a, b) => compareConsensus(a, b)
  );
  return {
    album,
    rank,
    score: album.consensusScore,
    listCount: lists.filter((l) => l.rank !== null).length,
    totalLists: lists.length,
    lists,
    prev: rank && rank > 1 ? site.top[rank - 2] : null,
    next: rank && rank < site.top.length ? site.top[rank] : null,
    byArtist,
    updated: site.updated,
  };
}

/**
 * List pages, keyed by URL slug. "consensus" is the Top 100 itself; "community" only
 * exists once the Community ranking is published.
 */
export const LIST_PAGES = {
  consensus: { key: "consensus", name: "The Consensus Top 100 Albums of All Time", short: "Consensus" },
  "apple-music": { key: "apple" },
  "rolling-stone": { key: "rs" },
  consequence: { key: "cos" },
  nme: { key: "nme" },
  "bbc-radio-2": {
    key: "bbc",
    about:
      "BBC Radio 2 listeners voted for their favourite albums in 2013, and the top 100 was counted down on 1 April 2013. The vote allowed one album per artist and studio albums only.",
  },
  "pitchfork-readers": {
    key: "pf",
    about:
      "Pitchfork readers voted for their favourite albums released between 1996 and 2021 to mark the site's 25th anniversary; Bordawax counts their top 100 of the 200 published.",
  },
  community: { key: "community", name: "The Bordawax Community Top 100 Albums", short: "Community" },
};

const SOURCE_LIST_SLUGS = ["apple-music", "rolling-stone", "consequence", "nme", "bbc-radio-2", "pitchfork-readers"];

/** URL slug for an internal list key ("rs" -> "rolling-stone"). */
export function listSlug(key) {
  return Object.keys(LIST_PAGES).find((slug) => LIST_PAGES[slug].key === key) || null;
}

/** Display name for a list key, from lists.json where available. */
export function listName(key) {
  const page = LIST_PAGES[listSlug(key)];
  return page?.name || LIST_NAMES[key] || LIST_META[key]?.name || key;
}

/**
 * Everything a list page needs, or null for an unknown list slug.
 * @param {object} env
 * @param {string} slug
 * @returns {Promise<object | null>}
 */
export async function getListView(env, slug) {
  const page = LIST_PAGES[slug];
  if (!page) return null;
  const site = await loadSiteCatalog(env);
  const key = page.key;
  const published = key !== "community" || site.communityPublished;
  const inCatalogue = (a) => site.albums.has(a.slug);

  let albums;
  if (key === "consensus") albums = site.top.map((a, i) => ({ album: a, rank: i + 1 }));
  else if (!published) albums = [];
  else
    albums = ALL_CATALOG.filter((a) => a.ranks[key] !== null && inCatalogue(a))
      .sort((a, b) => a.ranks[key] - b.ranks[key])
      .map((a) => ({ album: a, rank: a.ranks[key] }));

  // Facts that make each page more than a copy of the source list.
  const otherSources = LIST_KEYS.filter((k) => k !== key && k !== "community");
  const onlyHere = key === "consensus" ? [] : albums.filter(({ album }) => otherSources.every((k) => album.ranks[k] === null));
  const inTop = key === "consensus" ? albums.length : albums.filter(({ album }) => site.rankBySlug.has(album.slug)).length;
  const artistCounts = new Map();
  const decades = new Map();
  for (const { album } of albums) {
    artistCounts.set(album.artist, (artistCounts.get(album.artist) || 0) + 1);
    if (album.year) {
      const d = `${Math.floor(album.year / 10) * 10}s`;
      decades.set(d, (decades.get(d) || 0) + 1);
    }
  }
  const topArtists = [...artistCounts].filter(([, n]) => n > 1).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 5);
  const decadeSpread = [...decades].sort((a, b) => a[0].localeCompare(b[0]));

  return {
    slug,
    key,
    name: listName(key),
    year: LIST_YEARS[key] || null,
    about: page.about || null,
    published,
    albums,
    consensusRank: (a) => site.rankBySlug.get(a.slug) || null,
    stats: { inTop, onlyHere: onlyHere.map((x) => x.album), topArtists, decadeSpread },
    others: [
      ...(slug === "consensus" ? [] : ["consensus"]),
      ...SOURCE_LIST_SLUGS.filter((s) => s !== slug),
      ...(site.communityPublished && slug !== "community" ? ["community"] : []),
    ].map((s) => ({ slug: s, name: listName(LIST_PAGES[s].key), year: LIST_YEARS[LIST_PAGES[s].key] || null })),
    updated: site.updated,
  };
}

/** Slugs and last-updated date for the sitemap. */
export async function sitemapEntries(env) {
  const site = await loadSiteCatalog(env);
  const lists = Object.keys(LIST_PAGES).filter((slug) => slug !== "community" || site.communityPublished);
  return { slugs: [...site.albums].sort(), lists, updated: site.updated };
}
