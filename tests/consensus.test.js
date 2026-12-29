import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Regression guard for the Phase A refactor: the consensus must produce exactly the
// scores, list counts, average ranks and Top 100 order captured before the change.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
globalThis.fetch = async (p) => ({
  ok: true,
  status: 200,
  json: async () => JSON.parse(fs.readFileSync(path.join(root, p.replace(/^\.\//, "")), "utf8")),
});

const data = await import("../js/data.js");
const { LIST_KEYS, WEIGHT_PRESETS } = await import("../js/config.js");
const baseline = JSON.parse(fs.readFileSync(path.join(root, "tests/fixtures/consensus-baseline.json"), "utf8"));
await data.loadCatalog();

const presets = { ...WEIGHT_PRESETS, ...baseline._weights };

for (const [name, weights] of Object.entries(presets)) {
  test(`consensus matches baseline for "${name}" weights`, () => {
    data.recomputeConsensus(weights);
    const scores = Object.fromEntries(
      data.ALL_CATALOG.filter((a) => a.slug in baseline[name].scores).map((a) => [
        a.slug,
        [a.consensusScore, a.listCount, a.avgRank],
      ])
    );
    assert.deepEqual(scores, baseline[name].scores);
    assert.deepEqual(
      data.getActiveListAlbums("consensus").map((a) => a.slug),
      baseline[name].top
    );
  });
}

for (const key of LIST_KEYS) {
  test(`list "${key}" contents match baseline`, () => {
    assert.deepEqual(
      data.getActiveListAlbums(key).map((a) => a.slug),
      baseline[`list_${key}`]
    );
  });
}

// Adding a list must not change the maths: with the newer lists weighted 0, every album's
// score is its score from before they were added, scaled by (lists now) / (lists then), as
// scores are a weighted mean times the number of lists. The fixtures were captured before
// BBC Radio 2 (4 lists) and before the Pitchfork readers' list (5 lists).
const n = LIST_KEYS.length;
for (const [file, zeroed] of [
  ["consensus-baseline-4lists.json", ["bbc", "pf"]],
  ["consensus-baseline-5lists.json", ["pf"]],
]) {
  const before = JSON.parse(fs.readFileSync(path.join(root, "tests/fixtures", file), "utf8"));
  const m = n - zeroed.length;
  test(`zero-weighting ${zeroed.join(" and ")} leaves the ${m}-list consensus order and scores intact`, () => {
    for (const [name, weights] of Object.entries({ ...WEIGHT_PRESETS, ...before._weights })) {
      data.recomputeConsensus({ ...weights, ...Object.fromEntries(zeroed.map((k) => [k, 0])) });
      const bySlug = new Map(data.ALL_CATALOG.map((a) => [a.slug, a]));
      for (const [slug, [score, , avg]] of Object.entries(before[name].scores)) {
        assert.ok(Math.abs(bySlug.get(slug).consensusScore - (score * n) / m) <= 0.15, `${name} ${slug}`);
        if (zeroed.every((k) => !bySlug.get(slug).ranks[k])) assert.equal(bySlug.get(slug).avgRank, avg, `${name} ${slug}`);
      }
      const top = data.getActiveListAlbums("consensus").map((a) => a.slug);
      if (name !== "equal") assert.deepEqual(top, before[name].top, name);
    }
  });
}

test("every preset weights every source list, and the equal preset weights them 1.0", () => {
  for (const [name, weights] of Object.entries(WEIGHT_PRESETS)) {
    assert.deepEqual(Object.keys(weights).sort(), LIST_KEYS.filter((k) => k !== "community").sort(), name);
  }
  assert.ok(Object.values(WEIGHT_PRESETS.equal).every((v) => v === 1.0));
});

test("buildCatalog skips ranked slugs missing from the albums payload, keeping the others' ranks", () => {
  const albums = { albums: { "a-x": { title: "A", artist: "X", year: 1990 }, "c-z": { title: "C", artist: "Z", year: 1991 } } };
  const lists = { lists: { "bbc-radio-2": { name: "BBC", year: 2013, ranks: ["a-x", "b-y", "c-z"] } } };
  const built = data.buildCatalog(albums, lists);
  assert.deepEqual(built.map((a) => a.slug).sort(), ["a-x", "c-z"]);
  assert.equal(built.find((a) => a.slug === "c-z").ranks.bbc, 3);
  data.recomputeConsensus(WEIGHT_PRESETS.equal);
  assert.ok(built.every((a) => Number.isFinite(a.consensusScore)));
});
