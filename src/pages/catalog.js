/**
 * @fileoverview Album catalogue for server-rendered pages. Reuses the archive's
 * own ranking code (js/data.js, js/config.js) so an album page always shows the
 * same consensus rank and score as the archive with default weights. Cached per
 * Worker isolate for a minute, like getCatalog in routes.js.
 */

import { LIST_KEYS, LIST_META, defaultWeights, enableList } from "../../js/config.js";
import { ALL_CATALOG, CATALOG, LIST_YEARS, buildCatalog, compareConsensus, getActiveListAlbums, recomputeConsensus } from "../../js/data.js";
import { getVerifiedCoverUrl } from "../../js/art.js";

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
  if (cached && Date.now() - cachedAt < CACHE_MS) return cached;
  const [albumsPayload, listsPayload, community] = await Promise.all([
    readAsset(env, "data/albums.json"),
    readAsset(env, "data/lists.json"),
    communityRanks(env),
  ]);
  // Matches the archive: the Community list joins the consensus once it's published.
  if (community.length) enableList("community");
  buildCatalog(albumsPayload, listsPayload, community.length ? { community } : {});
  recomputeConsensus(defaultWeights());
  const top = getActiveListAlbums("consensus");
  cached = {
    albums: new Set(Object.keys(albumsPayload?.albums || {})),
    top,
    rankBySlug: new Map(top.map((a, i) => [a.slug, i + 1])),
    updated: albumsPayload?.updated || null,
    communityPublished: community.length > 0,
  };
  cachedAt = Date.now();
  return cached;
}

/** Public cover path for an album (covers are named after the album slug). */
export function coverPath(album) {
  return getVerifiedCoverUrl(album).replace(/^\.\//, "/") || "";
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

/** Slugs and last-updated date for the sitemap. */
export async function sitemapEntries(env) {
  const site = await loadSiteCatalog(env);
  return { slugs: [...site.albums].sort(), updated: site.updated };
}
