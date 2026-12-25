#!/usr/bin/env node
/**
 * Parity check for the JavaScript importer (src/importer/) against the Python one it
 * was ported from. For every album whose data/tracks/<slug>.json has
 * "source": "wikipedia", this fetches the album's current Wikipedia page, parses it
 * with the JS port AND with scripts/bordawax_import/wikipedia.py (same wikitext), and
 * compares tracks and personnel with the committed track file.
 *
 *   node scripts/importer_parity.mjs                 # all Wikipedia-sourced albums
 *   node scripts/importer_parity.mjs --only <slug>…  # just these
 *   node scripts/importer_parity.mjs --json out.json # also write the full report
 *
 * Results: "match" (JS = file), "port bug" (JS ≠ Python on the same wikitext) or
 * "page changed" (JS = Python ≠ file: Wikipedia was edited since the import).
 * Responses are cached in $TMPDIR/bordawax-wiki-cache so re-runs don't hit Wikipedia.
 * Needs network; runs 2 albums at a time.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import {
  allWritingLine,
  expandWriters,
  io,
  lyricsLine,
  musicLine,
  parseNumbered,
  parsePersonnel,
  parseTracklists,
  resolve,
} from "../src/importer/wikipedia.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CACHE = path.join(os.tmpdir(), "bordawax-wiki-cache");
const CONCURRENCY = 2;
fs.mkdirSync(CACHE, { recursive: true });

const args = process.argv.slice(2);
const onlyAt = args.indexOf("--only");
const only = onlyAt === -1 ? null : args.slice(onlyAt + 1).filter((a) => !a.startsWith("--"));
const jsonAt = args.indexOf("--json");
const jsonOut = jsonAt === -1 ? null : args[jsonAt + 1];

// Cache every HTTP response on disk (keyed by URL); only uncached requests are polite-delayed.
const realFetch = globalThis.fetch;
let lastWasCached = false;
io.fetch = async (url, init) => {
  const file = path.join(CACHE, `${createHash("sha256").update(String(url)).digest("hex").slice(0, 32)}.json`);
  if (fs.existsSync(file)) {
    lastWasCached = true;
    const { status, body } = JSON.parse(fs.readFileSync(file, "utf8"));
    return new Response(body, { status });
  }
  lastWasCached = false;
  const res = await realFetch(url, init);
  const body = await res.text();
  if (res.ok) fs.writeFileSync(file, JSON.stringify({ url: String(url), status: res.status, body }));
  return new Response(body, { status: res.status });
};
const realSleep = io.sleep;
io.sleep = (ms) => (lastWasCached && ms <= 1000 ? Promise.resolve() : realSleep(ms));

/** JS port of album_details' parsing (no cover lookup), shaped like a track file. */
function parseJs(text) {
  const dw = allWritingLine(text) || [...new Set([lyricsLine(text), musicLine(text)].filter(Boolean))].join(", ");
  let tracks = parseTracklists(text, dw);
  if (!tracks.length) tracks = parseNumbered(text, dw);
  const personnel = parsePersonnel(text) || { musicians: [], production: [] };
  tracks = expandWriters(tracks, ["musicians", "production"].flatMap((k) => personnel[k].map((p) => p.name)));
  return { tracks: shapeTracks(tracks), personnel };
}

// As in plan_album: renumber, and the credit falls back to the writer.
const shapeTracks = (tracks) =>
  tracks.map((t, i) => ({ number: i + 1, title: t.title, duration: t.duration, writer: t.writer, credit: t.credit || t.writer }));

const PY_PARSER = `
import json, sys
sys.path.insert(0, ${JSON.stringify(path.join(ROOT, "scripts"))})
from bordawax_import import wikipedia as w
out = {}
for slug, text in json.load(sys.stdin).items():
    try:
        dw = w.all_writing_line(text) or ", ".join(dict.fromkeys(x for x in (w.lyrics_line(text), w.music_line(text)) if x))
        tracks = w.parse_tracklists(text, dw) or w.parse_numbered(text, dw)
        pers = w.parse_personnel(text) or {"musicians": [], "production": []}
        tracks = w.expand_writers(tracks, [p["name"] for k in ("musicians", "production") for p in pers.get(k, [])])
        out[slug] = {"tracks": [{"number": i, "title": t["title"], "duration": t["duration"], "writer": t["writer"],
                                 "credit": t.get("credit") or t["writer"]} for i, t in enumerate(tracks, start=1)],
                     "personnel": pers}
    except Exception as exc:
        out[slug] = {"error": repr(exc)}
print(json.dumps(out))
`;

function firstDifference(a, b) {
  for (const key of ["tracks", "personnel"]) {
    if (isDeepStrictEqual(a[key], b[key])) continue;
    if (key === "tracks") {
      if (a.tracks.length !== b.tracks.length) return `tracks: ${a.tracks.length} vs ${b.tracks.length}`;
      const i = a.tracks.findIndex((t, n) => !isDeepStrictEqual(t, b.tracks[n]));
      const field = Object.keys(a.tracks[i]).find((f) => a.tracks[i][f] !== b.tracks[i][f]);
      return `track ${i + 1} ${field}: ${JSON.stringify(a.tracks[i][field])} vs ${JSON.stringify(b.tracks[i][field])}`;
    }
    for (const g of ["musicians", "production"]) {
      const [x, y] = [a.personnel?.[g] || [], b.personnel?.[g] || []];
      if (isDeepStrictEqual(x, y)) continue;
      if (x.length !== y.length) return `${g}: ${x.length} vs ${y.length}`;
      const i = x.findIndex((p, n) => !isDeepStrictEqual(p, y[n]));
      return `${g} ${i + 1}: ${JSON.stringify(x[i])} vs ${JSON.stringify(y[i])}`;
    }
  }
  return null;
}

const albums = JSON.parse(fs.readFileSync(path.join(ROOT, "data/albums.json"), "utf8")).albums;
const targets = Object.keys(albums)
  .filter((slug) => (!only || only.includes(slug)) && fs.existsSync(path.join(ROOT, `data/tracks/${slug}.json`)))
  .map((slug) => ({ slug, file: JSON.parse(fs.readFileSync(path.join(ROOT, `data/tracks/${slug}.json`), "utf8")) }))
  .filter((t) => t.file.source === "wikipedia");

console.log(`Checking ${targets.length} Wikipedia-sourced albums…`);
const texts = {};
const results = [];
const queue = [...targets];
let done = 0;
await Promise.all(
  Array.from({ length: CONCURRENCY }, async () => {
    while (queue.length) {
      const { slug, file } = queue.shift();
      const meta = albums[slug];
      const result = { slug, title: meta.title, artist: meta.artist };
      try {
        const [page, text] = await resolve({ title: meta.title, artist: meta.artist });
        result.page = page;
        if (!text) result.status = "no page";
        else {
          texts[slug] = text;
          result.js = parseJs(text);
          result.fileDiff = firstDifference(result.js, file);
        }
      } catch (err) {
        result.status = "error";
        result.error = err?.message || String(err);
      }
      results.push(result);
      if (++done % 20 === 0) console.log(`  ${done}/${targets.length}`);
    }
  })
);

const py = spawnSync("python3", ["-c", PY_PARSER], { input: JSON.stringify(texts), maxBuffer: 256 * 1024 * 1024, encoding: "utf8" });
if (py.status !== 0) throw new Error(`Python parser failed: ${py.stderr}`);
const pyOut = JSON.parse(py.stdout);

for (const r of results) {
  if (r.status) continue;
  const p = pyOut[r.slug];
  r.pyDiff = p.error ? `python error ${p.error}` : firstDifference(r.js, p);
  r.status = !r.fileDiff ? "match" : r.pyDiff ? "port bug" : "page changed";
}

results.sort((a, b) => a.slug.localeCompare(b.slug));
const by = (s) => results.filter((r) => r.status === s);
console.log(`\nmatch: ${by("match").length}, page changed: ${by("page changed").length}, port bug: ${by("port bug").length}, no page: ${by("no page").length}, error: ${by("error").length}`);
for (const r of results.filter((x) => x.status !== "match")) {
  console.log(`\n${r.status.toUpperCase()}  ${r.slug}  (${r.page || "no page"})`);
  if (r.error) console.log(`  ${r.error}`);
  if (r.fileDiff) console.log(`  vs file:   ${r.fileDiff}`);
  if (r.pyDiff) console.log(`  vs python: ${r.pyDiff}`);
}
if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify(results.map(({ js, ...r }) => r), null, 2));
process.exit(by("port bug").length || by("error").length ? 1 : 0);
