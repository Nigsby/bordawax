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
import { POSTS } from "../blog/index.js";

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
  const { site, forAlbum } = await loadBrowse(env);
  if (!site.albums.has(slug)) return null;
  const album = CATALOG.get(slug);
  const rank = site.rankBySlug.get(slug) || null;
  const lists = LIST_KEYS.filter((key) => key !== "community" || site.communityPublished).map((key) => ({
    key,
    name: LIST_META[key]?.name || key,
    short: LIST_META[key]?.short || key,
    column: LIST_META[key]?.column || LIST_META[key]?.name || key,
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
    // The year, decade, genre and artist pages this album is on, and where it ranks on each.
    browse: forAlbum(album).map((p) => ({ path: p.path, type: p.type, label: p.label, position: p.albums.indexOf(album) + 1, count: p.albums.length })),
    // How many catalogue albums are on every source list (for "one of N on all six").
    onAllLists: ALL_CATALOG.filter((a) => site.albums.has(a.slug) && lists.every((l) => a.ranks[l.key] !== null)).length,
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

/**
 * Browse pages: the catalogue grouped by decade, year, genre and artist, each ranked by
 * consensus score, for searches like "best albums of 1977" or "best Radiohead albums".
 * A group only gets a page once it has enough albums to be worth one.
 */
export const BROWSE_MIN = { decade: 5, year: 5, genre: 8, artist: 3 };

/** URL path of a browse page: /best/1970s, /best/1977, /best/hip-hop, /artist/radiohead. */
export function browsePath(type, slug) {
  return type === "artist" ? `/artist/${slug}` : `/best/${slug}`;
}

/** Same slug rules as album slugs ("R&B/Soul" -> "r-and-b-soul", "Björk" -> "bjork"). */
function browseSlug(text) {
  return String(text)
    .toLowerCase()
    .replace(/[æøßœðþłđ]/g, (c) => ({ æ: "ae", ø: "o", ß: "ss", œ: "oe", ð: "d", þ: "th", ł: "l", đ: "d" })[c])
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/&/g, " and ")
    .replace(/'/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Every browse page, built once per catalogue load.
 * @returns {{ pages: Map<string, object>, forAlbum: (album: object) => object[] }}
 *   pages is keyed by path; each page is { type, slug, path, label, value, albums }.
 */
function buildBrowse(site) {
  const groups = new Map();
  const add = (type, value, label, album) => {
    const slug = type === "decade" ? label.toLowerCase() : type === "year" ? String(value) : browseSlug(label);
    const path = browsePath(type, slug);
    if (!groups.has(path)) groups.set(path, { type, slug, path, label, value, albums: [] });
    groups.get(path).albums.push(album);
  };
  for (const album of ALL_CATALOG) {
    if (!site.albums.has(album.slug)) continue;
    if (album.year) {
      const decade = Math.floor(album.year / 10) * 10;
      add("decade", decade, `${decade}s`, album);
      add("year", album.year, String(album.year), album);
    }
    if (album.genre && album.genre !== "Uncategorized") add("genre", album.genre, album.genre, album);
    if (album.artist) add("artist", album.artist, album.artist, album);
  }
  const pages = new Map();
  for (const [path, g] of groups) {
    if (g.albums.length < BROWSE_MIN[g.type]) continue;
    g.albums.sort((a, b) => compareConsensus(a, b));
    pages.set(path, g);
  }
  const forAlbum = (album) =>
    [
      album.year && browsePath("year", String(album.year)),
      album.year && browsePath("decade", `${Math.floor(album.year / 10) * 10}s`),
      album.genre && browsePath("genre", browseSlug(album.genre)),
      album.artist && browsePath("artist", browseSlug(album.artist)),
    ]
      .filter((p) => p && pages.has(p))
      .map((p) => pages.get(p));
  return { pages, forAlbum };
}

/** The browse pages for the current catalogue (cached with it). */
export async function loadBrowse(env) {
  const site = await loadSiteCatalog(env);
  if (!site.browse) site.browse = buildBrowse(site);
  return { site, ...site.browse };
}

/**
 * Everything a browse page needs, or null when there is no page at that path.
 * @param {object} env
 * @param {string} path e.g. "/best/1977"
 */
export async function getBrowseView(env, path) {
  const { site, pages } = await loadBrowse(env);
  const page = pages.get(path);
  if (!page) return null;
  const all = [...pages.values()];
  const ofType = (type) => all.filter((p) => p.type === type);
  let related;
  if (page.type === "year") {
    // The decade, then the nearest years that have pages.
    const decade = pages.get(browsePath("decade", `${Math.floor(page.value / 10) * 10}s`));
    const years = ofType("year").filter((p) => p !== page).sort((a, b) => Math.abs(a.value - page.value) - Math.abs(b.value - page.value) || a.value - b.value).slice(0, 8).sort((a, b) => a.value - b.value);
    related = [...(decade ? [decade] : []), ...years];
  } else if (page.type === "decade") {
    const years = ofType("year").filter((p) => Math.floor(p.value / 10) * 10 === page.value).sort((a, b) => a.value - b.value);
    related = [...ofType("decade").filter((p) => p !== page).sort((a, b) => a.value - b.value), ...years];
  } else if (page.type === "genre") {
    related = ofType("genre").filter((p) => p !== page).sort((a, b) => b.albums.length - a.albums.length);
  } else {
    // Artists sharing this artist's main genre, the most-featured first.
    const genre = page.albums[0]?.genre;
    related = ofType("artist").filter((p) => p !== page).sort((a, b) => (b.albums[0]?.genre === genre) - (a.albums[0]?.genre === genre) || b.albums.length - a.albums.length || a.label.localeCompare(b.label)).slice(0, 10);
  }
  const count = (key) => {
    const m = new Map();
    for (const a of page.albums) if (a[key]) m.set(a[key], (m.get(a[key]) || 0) + 1);
    return [...m];
  };
  const decades = (() => {
    const m = new Map();
    for (const a of page.albums) if (a.year) m.set(`${Math.floor(a.year / 10) * 10}s`, (m.get(`${Math.floor(a.year / 10) * 10}s`) || 0) + 1);
    return [...m].sort((a, b) => a[0].localeCompare(b[0]));
  })();
  return {
    ...page,
    consensusRank: (a) => site.rankBySlug.get(a.slug) || null,
    inTop: page.albums.filter((a) => site.rankBySlug.has(a.slug)).length,
    topArtists: page.type === "artist" ? [] : count("artist").filter(([, n]) => n > 1).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 5),
    genres: page.type === "genre" ? [] : count("genre").sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])),
    decades: page.type === "decade" || page.type === "year" ? [] : decades,
    related,
    updated: site.updated,
  };
}

/** Every browse page, grouped by type, for the /best index. */
export async function getBrowseIndex(env) {
  const { pages } = await loadBrowse(env);
  const all = [...pages.values()];
  const by = (type, sort) => all.filter((p) => p.type === type).sort(sort);
  return {
    decades: by("decade", (a, b) => a.value - b.value),
    genres: by("genre", (a, b) => b.albums.length - a.albums.length),
    years: by("year", (a, b) => a.value - b.value),
    artists: by("artist", (a, b) => a.label.localeCompare(b.label)),
  };
}

/** Slugs and last-updated date for the sitemap. */
export async function sitemapEntries(env) {
  const { site, pages } = await loadBrowse(env);
  const lists = Object.keys(LIST_PAGES).filter((slug) => slug !== "community" || site.communityPublished);
  const blog = ["/blog", ...POSTS.map((p) => `/blog/${p.slug}`)];
  return { slugs: [...site.albums].sort(), lists, browse: ["/best", ...[...pages.keys()].sort()], blog, updated: site.updated };
}
