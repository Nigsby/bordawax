/**
 * @fileoverview Community ranking rules (pure functions, no Cloudflare APIs).
 *
 * Rules agreed for Bordawax:
 * - Each user has one counted list; only lists with at least `minLength`
 *   catalogue albums are eligible ballots.
 * - Lists are capped at `maxLength` albums. A list of length L awards
 *   `L - rank + 1` points, so shorter lists are scaled down by their length
 *   (a 25-album list gives its #1 25 points; a 100-album list gives 100).
 * - Albums are ranked by total points, then by number of lists, then by
 *   average rank, then by slug, and the top `maxLength` form the Community list.
 * - Nothing is published until at least `minBallots` eligible lists exist.
 */

export const COMMUNITY_DEFAULTS = Object.freeze({
  minLength: 25,
  maxLength: 100,
  minBallots: 5,
});

/**
 * Normalises one ballot: keeps catalogue albums only, drops duplicates (first
 * occurrence wins), and caps the length.
 * @param {string[]} slugs ordered album slugs, best first
 * @param {Set<string>} catalog slugs present in albums.json
 * @param {number} maxLength
 * @returns {string[]}
 */
export function normaliseBallot(slugs, catalog, maxLength = COMMUNITY_DEFAULTS.maxLength) {
  const seen = new Set();
  const out = [];
  for (const slug of slugs) {
    if (!catalog.has(slug) || seen.has(slug)) continue;
    seen.add(slug);
    out.push(slug);
    if (out.length === maxLength) break;
  }
  return out;
}

/**
 * Builds the Community ranking from users' counted lists.
 * @param {string[][]} ballots one ordered array of album slugs per counted list
 * @param {Set<string>} catalog slugs present in albums.json
 * @param {{ minLength?: number, maxLength?: number, minBallots?: number }} [options]
 * @returns {{ ranks: string[], ballotCount: number, published: boolean }}
 */
export function buildCommunityRanking(ballots, catalog, options = {}) {
  const { minLength, maxLength, minBallots } = { ...COMMUNITY_DEFAULTS, ...options };
  const totals = new Map(); // slug -> { points, lists, rankSum }

  let ballotCount = 0;
  for (const raw of ballots) {
    const ballot = normaliseBallot(raw, catalog, maxLength);
    if (ballot.length < minLength) continue;
    ballotCount++;
    const length = ballot.length;
    ballot.forEach((slug, idx) => {
      const rank = idx + 1;
      const entry = totals.get(slug) || { points: 0, lists: 0, rankSum: 0 };
      entry.points += length - rank + 1;
      entry.lists += 1;
      entry.rankSum += rank;
      totals.set(slug, entry);
    });
  }

  if (ballotCount < minBallots) {
    return { ranks: [], ballotCount, published: false };
  }

  const ranks = [...totals.entries()]
    .sort(
      ([slugA, a], [slugB, b]) =>
        b.points - a.points ||
        b.lists - a.lists ||
        a.rankSum / a.lists - b.rankSum / b.lists ||
        slugA.localeCompare(slugB)
    )
    .slice(0, maxLength)
    .map(([slug]) => slug);

  return { ranks, ballotCount, published: true };
}
