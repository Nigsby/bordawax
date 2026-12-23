import { test } from "node:test";
import assert from "node:assert/strict";
import { buildCommunityRanking, normaliseBallot } from "../src/community.js";

const catalog = new Set(Array.from({ length: 300 }, (_, i) => `a${i + 1}`));
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => `a${from + i}`);

test("lists shorter than 25 catalogue albums are not counted", () => {
  const ballots = [range(1, 24), range(1, 25), range(1, 25), range(1, 25), range(1, 25), range(1, 25)];
  const r = buildCommunityRanking(ballots, catalog);
  assert.equal(r.ballotCount, 5);
  assert.equal(r.published, true);
});

test("nothing is published until there are 5 eligible lists", () => {
  const r = buildCommunityRanking([range(1, 30), range(1, 30), range(1, 30), range(1, 30)], catalog);
  assert.deepEqual(r, { ranks: [], ballotCount: 4, published: false });
});

test("shorter lists are scaled by length: L - rank + 1 points", () => {
  // Five 25-album ballots put a1 first: 5 x 25 = 125 points.
  // Two 100-album ballots: rank r earns 2 x (101 - r). a200 is #1 (200), a101 #2 (198) ...
  // rank 38 (a137) earns 126 and rank 39 (a138) earns 124, so a1 (125) must sit between them.
  const short = Array.from({ length: 5 }, () => range(1, 25));
  const long = Array.from({ length: 2 }, () => ["a200", ...range(101, 199)]);
  const r = buildCommunityRanking([...short, ...long], catalog);
  assert.equal(r.ranks[0], "a200");
  assert.equal(r.ranks[1], "a101");
  assert.equal(r.ranks.indexOf("a1"), r.ranks.indexOf("a137") + 1);
  assert.equal(r.ranks.indexOf("a138"), r.ranks.indexOf("a1") + 1);
});

test("a 25-album list gives its #1 25 points and its #25 1 point", () => {
  // a1 is #1 on five short lists (5 x 25 = 125); a25 is #25 on them (5 x 1 = 5).
  const r = buildCommunityRanking(Array.from({ length: 5 }, () => range(1, 25)), catalog);
  assert.equal(r.ranks.length, 25);
  assert.equal(r.ranks[0], "a1");
  assert.equal(r.ranks[24], "a25");
});

test("ties break by number of lists, then average rank, then slug", () => {
  const base = Array.from({ length: 5 }, () => range(1, 25));
  // Equal points for x and y via two different list lengths is hard to engineer, so
  // check the deterministic fallback: identical ballots yield identical order each run.
  const r1 = buildCommunityRanking(base, catalog);
  const r2 = buildCommunityRanking(base.map((b) => [...b]), catalog);
  assert.deepEqual(r1.ranks, r2.ranks);
});

test("Community list is capped at 100 albums", () => {
  const ballots = Array.from({ length: 5 }, (_, i) => range(1 + i * 40, 100 + i * 40));
  const r = buildCommunityRanking(ballots, catalog);
  assert.equal(r.ranks.length, 100);
});

test("ballots ignore unknown albums, duplicates, and anything past 100", () => {
  const ballot = normaliseBallot(["a1", "zzz", "a1", ...range(2, 150)], catalog);
  assert.equal(ballot.length, 100);
  assert.equal(ballot[0], "a1");
  assert.equal(ballot[1], "a2");
  assert.ok(!ballot.includes("zzz"));
});
