#!/usr/bin/env node
/**
 * Imports albums outside the submission/queue flow (e.g. the albums of a new source
 * list), with the Worker's importer run in Node: planAlbum (Wikipedia tracks,
 * personnel, year, infobox casing and label, cover + thumbnail), validatePlan against
 * the target catalogue, then the covers go to R2 and one idempotent INSERT per album
 * to D1 (`ON CONFLICT(slug) DO NOTHING`, so a re-run never overwrites an edited album).
 *
 *   node scripts/import_list_albums.mjs to-import.json [--dry-run] [--remote] [--out DIR]
 *
 * Input: [{ title, artist, genre, label?, note, page? }]. The slug is
 * slugify(`${title} ${artist}`), as approving a submission makes it; `page` names
 * the Wikipedia page when the search finds the wrong one; a blank label is taken
 * from the infobox.
 *
 * Local D1/R2 by default (wrangler --local); --remote writes to production.
 * --dry-run plans and reports only. Resumable: albums already in the target D1, or
 * OK in the state file (<out>/state.json) of an earlier run, are skipped. Writes
 * <out>/covers/, <out>/import.sql (every OK album so far) and the report
 * (<out>/import-report.md, or --report FILE). Wikipedia/iTunes responses are cached
 * as in scripts/importer_parity.mjs; iTunes requests are 3 s apart.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { VERIFIED_ORIGINAL_COVERS } from "../js/art.js";
import { GENRE_STYLES, normKey } from "../js/config.js";
import { slugify } from "../src/http.js";
import { THUMB_SIZE } from "../src/importer/covers.js";
import { coverContentType, coverKey } from "../src/importer/image.js";
import { planAlbum, validatePlan } from "../src/importer/index.js";
import { installWikiCache } from "./wiki_cache.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BUCKET = "bordawax-covers";
const DB = "bordawax";

const args = process.argv.slice(2);
const opt = (name, fallback = null) => {
  const at = args.indexOf(name);
  return at === -1 ? fallback : args[at + 1];
};
const inputPath = args.find((a, i) => !a.startsWith("--") && !["--out", "--report"].includes(args[i - 1]));
if (!inputPath) {
  console.error("usage: node scripts/import_list_albums.mjs to-import.json [--dry-run] [--remote] [--out DIR] [--report FILE]");
  process.exit(2);
}
const dryRun = args.includes("--dry-run");
const target = args.includes("--remote") ? "--remote" : "--local";
const outDir = path.resolve(opt("--out", path.join(path.dirname(path.resolve(inputPath)), "import-out")));
const reportPath = path.resolve(opt("--report", path.join(outDir, "import-report.md")));
const statePath = path.join(outDir, "state.json");
const sqlPath = path.join(outDir, "import.sql");

/** Runs wrangler; throws with its output on failure. */
function wrangler(...wargs) {
  const res = spawnSync("npx", ["wrangler", ...wargs, target], { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (res.status !== 0) throw new Error(`wrangler ${wargs.slice(0, 3).join(" ")} failed:\n${res.stdout}\n${res.stderr}`);
  return res.stdout;
}

const sql = (v) => (v === null || v === undefined ? "NULL" : typeof v === "number" ? String(v) : `'${String(v).replace(/'/g, "''")}'`);

/** The INSERT for one album (columns as upsertAlbumStatement in src/catalog-db.js). */
function insertSql(row) {
  const cols = Object.keys(row);
  return `INSERT INTO albums (${cols.join(", ")}) VALUES (${cols.map((c) => sql(row[c])).join(", ")}) ON CONFLICT(slug) DO NOTHING;`;
}

const items = JSON.parse(fs.readFileSync(inputPath, "utf8"));
if (!Array.isArray(items)) throw new Error(`${inputPath}: expected a JSON array`);
const state = fs.existsSync(statePath) ? JSON.parse(fs.readFileSync(statePath, "utf8")) : {};
if (!dryRun) fs.mkdirSync(path.join(outDir, "covers"), { recursive: true });

// The target catalogue, as validationCatalog in src/imports.js builds it.
const existing = JSON.parse(wrangler("d1", "execute", DB, "--json", "--command", "SELECT slug, title, artist FROM albums"))[0].results;
const catalog = {
  slugs: new Set(existing.map((r) => r.slug)),
  titleKeys: new Set([...existing.map((r) => normKey(`${r.title} ${r.artist}`)), ...Object.keys(VERIFIED_ORIGINAL_COVERS)]),
  genres: new Set(Object.keys(GENRE_STYLES)),
};
const inTarget = new Set(catalog.slugs);
console.log(`${existing.length} albums in the ${target.slice(2)} D1; ${items.length} to import${dryRun ? " (dry run)" : ""}`);

installWikiCache();

// Polite gap between albums (on top of the importer's per-request delays and retries).
const ALBUM_DELAY_MS = 1500;
let planned = 0;

const results = [];
for (const [i, item] of items.entries()) {
  const slug = slugify(`${item.title} ${item.artist}`);
  const result = { slug, title: item.title, artist: item.artist, warnings: [] };
  results.push(result);
  if (inTarget.has(slug)) {
    result.status = "SKIPPED";
    result.reason = `already in the ${target.slice(2)} D1`;
    if (state[slug]?.status === "OK") Object.assign(result, state[slug], { status: "SKIPPED" });
    continue;
  }
  if (state[slug]?.status === "OK" && !dryRun) {
    Object.assign(result, state[slug], { status: "SKIPPED", reason: "OK in an earlier run" });
    catalog.slugs.add(slug);
    catalog.titleKeys.add(normKey(`${state[slug].title} ${state[slug].artist}`));
    continue;
  }
  if (planned++) await new Promise((r) => setTimeout(r, ALBUM_DELAY_MS));
  process.stdout.write(`[${i + 1}/${items.length}] ${slug} … `);
  try {
    const plan = await planAlbum({ id: slug, album_slug: slug, ...item, label: item.label || "" });
    validatePlan(plan, catalog);
    Object.assign(result, {
      title: plan.entry.title,
      artist: plan.entry.artist,
      page: plan.page,
      year: plan.entry.year,
      label: plan.entry.label,
      tracks: plan.tracks.tracks.length,
      coverSource: plan.cover?.source || null,
      coverSize: plan.cover ? `${plan.cover.width}x${plan.cover.height}` : null,
      warnings: plan.warnings,
    });
    if (plan.errors.length) {
      result.status = "FAILED";
      result.reason = plan.errors.join("; ");
    } else {
      result.status = "OK";
      catalog.slugs.add(slug);
      catalog.titleKeys.add(normKey(`${plan.entry.title} ${plan.entry.artist}`));
      if (!dryRun) {
        const { cover, entry } = plan;
        const put = async (image) => {
          const key = await coverKey(image.data, image.ext);
          const file = path.join(outDir, key);
          fs.writeFileSync(file, image.data);
          wrangler("r2", "object", "put", `${BUCKET}/${key}`, "--file", file, "--content-type", coverContentType(image.ext),
            "--cache-control", "public, max-age=31536000, immutable");
          return key;
        };
        const key = await put(cover);
        // As in processImportJob: small covers are their own thumbnail.
        const thumbKey = cover.thumb ? await put(cover.thumb) : cover.width && cover.width <= THUMB_SIZE ? key : null;
        const now = Date.now();
        result.sql = insertSql({
          slug,
          title: entry.title,
          artist: entry.artist,
          year: entry.year,
          genre: entry.genre,
          label: entry.label,
          note: entry.note,
          cover_key: key,
          cover_width: cover.width,
          cover_height: cover.height,
          cover_source: cover.source,
          thumb_key: thumbKey,
          tracks_json: JSON.stringify(plan.tracks.tracks),
          personnel_json: JSON.stringify(plan.tracks.personnel),
          track_source: "wikipedia",
          apple_id: plan.apple_id ?? null,
          hidden: 0,
          created_at: now,
          updated_at: now,
        });
        result.coverKey = key;
        result.thumbKey = thumbKey;
        state[slug] = { ...result };
        fs.writeFileSync(statePath, JSON.stringify(state, null, 2));
      }
    }
  } catch (err) {
    result.status = "FAILED";
    result.reason = err?.message || String(err);
  }
  console.log(result.status + (result.reason ? ` (${result.reason})` : ""));
}

if (!dryRun) {
  // Every album OK so far (this run or earlier ones); DO NOTHING makes re-applying safe.
  const statements = Object.values(state).filter((s) => s.status === "OK" && s.sql).map((s) => s.sql);
  fs.writeFileSync(sqlPath, statements.length ? `${statements.join("\n")}\n` : "");
  if (statements.length) {
    wrangler("d1", "execute", DB, "--file", sqlPath, "--yes");
    console.log(`applied ${statements.length} inserts from ${sqlPath} to the ${target.slice(2)} D1`);
  }
}

const count = (s) => results.filter((r) => r.status === s).length;
const lines = [
  `# Import report: ${path.basename(inputPath)}`,
  "",
  `${new Date().toISOString()}, ${target.slice(2)} target${dryRun ? ", dry run (nothing written)" : ""}.`,
  `OK: ${count("OK")}, skipped: ${count("SKIPPED")}, failed: ${count("FAILED")} (of ${results.length}).`,
  "",
  "| Status | Slug | Year | Tracks | Cover | Notes |",
  "| --- | --- | --- | --- | --- | --- |",
  ...results.map((r) =>
    [
      r.status,
      r.slug,
      r.year ?? "",
      r.tracks ?? "",
      r.coverSource ? `${r.coverSource} (${r.coverSize})` : "",
      [r.reason, ...(r.warnings || [])].filter(Boolean).join("; "),
    ]
      .map((c) => String(c).replace(/\|/g, "\\|"))
      .join(" | ")
      .replace(/^/, "| ")
      .replace(/$/, " |")
  ),
  "",
];
fs.mkdirSync(path.dirname(reportPath), { recursive: true });
fs.writeFileSync(reportPath, lines.join("\n"));
console.log(`\nOK ${count("OK")}, skipped ${count("SKIPPED")}, failed ${count("FAILED")}; report: ${reportPath}`);
process.exit(count("FAILED") ? 1 : 0);
