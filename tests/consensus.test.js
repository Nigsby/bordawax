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
const { WEIGHT_PRESETS } = await import("../js/config.js");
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

for (const key of ["apple", "rs", "cos", "nme"]) {
  test(`list "${key}" contents match baseline`, () => {
    assert.deepEqual(
      data.getActiveListAlbums(key).map((a) => a.slug),
      baseline[`list_${key}`]
    );
  });
}
