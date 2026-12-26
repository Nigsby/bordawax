#!/usr/bin/env node
/**
 * Prepares corrections for albums the Wikipedia importer got wrong (stray brackets in
 * credits, "produced by" notes as writers, template leftovers, bonus tracks…). Reads a
 * dump of the live albums table, finds field defects with fieldDefects
 * (src/importer/validate.js), re-parses each defective album's Wikipedia page with the
 * fixed parser and writes SQL for a human to review and apply. Nothing is written to
 * any database.
 *
 *   npx wrangler d1 execute bordawax --remote --json \
 *     --command "SELECT slug, title, artist, track_source, tracks_json, personnel_json, updated_at FROM albums" > dump.json
 *   node scripts/fix_album_data.mjs [dump.json] [--out-dir /tmp/bwf]
 *
 * Writes <out-dir>/fixes.sql and <out-dir>/fixes-report.md (defaults: the dump's
 * directory, /tmp/bwf/albums-live.json). Rules:
 * - only track_source 'wikipedia' albums with at least one defect are changed; canonical
 *   albums and defect-free rows (including hand edits) are never touched;
 * - within an album only the defective fields change: a track's defective title,
 *   duration, writer or credit (a writer brings its credit along; a bad credit alone is
 *   rebuilt from the live writer), a defective personnel entry. The whole tracks array
 *   is replaced only when the live one has extra tracks (a bonus edition merged in) and
 *   the re-import is a clean prefix of it; the whole personnel only when entries can't
 *   be lined up and the re-import is clean. Both are reported;
 * - MANUAL below covers what the parser can't know;
 * - each UPDATE is guarded by the live updated_at, so a manual edit made since the dump
 *   is never overwritten (the UPDATE then changes nothing, and the album_edits row is
 *   only inserted when it did change the album).
 * Wikipedia responses are cached like scripts/importer_parity.mjs (scripts/wiki_cache.mjs).
 */
import fs from "node:fs";
import path from "node:path";
import { validateAlbumEdit } from "../src/album-admin.js";
import { fieldDefects } from "../src/importer/validate.js";
import { norm, parsePage, resolve, surnameCredit } from "../src/importer/wikipedia.js";
import { installWikiCache } from "./wiki_cache.mjs";

const ADMIN_ID = "FGexTAPmK24AWCL2IdQg5g";
const SOURCE = "scripts/fix_album_data.mjs";
// D1 rejects single statements over 100 KB.
const MAX_STATEMENT_BYTES = 100_000;
const TRACK_FIELDS = ["title", "duration", "writer", "credit"];

const args = process.argv.slice(2);
const outAt = args.indexOf("--out-dir");
const dumpPath = args.find((a, i) => !a.startsWith("--") && (outAt === -1 || i !== outAt + 1)) || "/tmp/bwf/albums-live.json";
const outDir = outAt === -1 ? path.dirname(dumpPath) : args[outAt + 1];

/**
 * Fixes the parser can't make, by slug. Each gets the corrected { tracks, personnel }
 * and changes it in place only where the bad value is still there, returning the
 * changed paths.
 */
const MANUAL = {
  "led-zeppelin-ii-led-zeppelin": ({ personnel }) =>
    (personnel?.production || []).flatMap((p, i) => {
      if (p.name !== "Barry Diament at Atlantic Studios") return [];
      Object.assign(p, { name: "Barry Diament", roles: "Mastering (1987 CD, Atlantic Studios)" });
      return [`personnel.production.${i + 1}.name`, `personnel.production.${i + 1}.roles`];
    }),
  "the-fame-monster-lady-gaga": ({ personnel }) =>
    (personnel?.production || []).flatMap((p, i) => {
      if (p.name !== "Jack Joseph Puig" || p.roles !== "Mixing {track 4)") return [];
      p.roles = "Mixing (track 4)";
      return [`personnel.production.${i + 1}.roles`];
    }),
  "graceland-paul-simon": ({ personnel }) =>
    (personnel?.musicians || []).flatMap((p, i) => {
      if (p.name !== "Rob Mounsey" || !p.roles.includes("[uncredited on album]")) return [];
      p.roles = p.roles.replace(/\s*\[uncredited on album\]/, " (uncredited)");
      return [`personnel.musicians.${i + 1}.roles`];
    }),
  // Wikipedia gives no per-song writers for this album: the group is credited.
  "enter-the-wu-tang-36-chambers-wu-tang-clan": ({ tracks }) =>
    tracks.flatMap((t, i) => {
      const out = [];
      if (/produced by|^$/i.test(t.writer)) {
        t.writer = "Wu-Tang Clan";
        out.push(`tracks.${i + 1}.writer`);
      }
      if (t.writer === "Wu-Tang Clan" && t.credit !== "Wu-Tang Clan") {
        t.credit = "Wu-Tang Clan";
        out.push(`tracks.${i + 1}.credit`);
      }
      return out;
    }),
  "the-libertines-the-libertines": ({ tracks }) => {
    const t = tracks[13];
    if (!t || !/France/.test(t.title)) return [];
    // Two songs on one track: "France" is Barât's alone.
    const fixed = {
      title: "What Became of the Likely Lads / France",
      writer: "Peter Doherty, Carl Barât (\"What Became of the Likely Lads\"); Carl Barât (\"France\")",
      credit: "Doherty–Barât",
    };
    const out = Object.keys(fixed).filter((k) => t[k] !== fixed[k]).map((k) => `tracks.14.${k}`);
    Object.assign(t, fixed);
    return out;
  },
  // Lyrics by Edwards (credited as Richey James) except where Wikipedia's Lyrics column
  // says otherwise; all music by Bradfield and Moore.
  "the-holy-bible-manic-street-preachers": ({ tracks }) => {
    const lyrics = { 2: ["Nicky Wire"], 3: ["Richey Edwards", "Nicky Wire"], 8: ["Richey Edwards", "Nicky Wire"], 9: ["Richey Edwards", "Nicky Wire"], 10: ["Nicky Wire"] };
    return tracks.flatMap((t) => {
      const words = lyrics[t.number] || ["Richey Edwards"];
      const writer = `${words.join(", ")} (lyrics); James Dean Bradfield, Sean Moore (music)`;
      const credit = [...words, "James Dean Bradfield", "Sean Moore"].map((n) => n.split(" ").pop()).join(", ");
      const out = [];
      if (t.writer !== writer) out.push(`tracks.${t.number}.writer`);
      if (t.credit !== credit) out.push(`tracks.${t.number}.credit`);
      Object.assign(t, { writer, credit });
      return out;
    });
  },
  "ready-to-die-the-notorious-b-i-g": ({ tracks }) => {
    const t = tracks[7];
    if (!t || !/censored/.test(t.title)) return [];
    t.title = "Fuck Me (Interlude)";
    return ["tracks.8.title"];
  },
};

const sql = (v) => (v === null || v === undefined ? "NULL" : typeof v === "number" ? String(v) : `'${String(v).replace(/'/g, "''")}'`);
const clip = (s, n = 140) => {
  const t = typeof s === "string" ? s : JSON.stringify(s);
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};
const parseJson = (s, fallback) => {
  try {
    return s ? JSON.parse(s) : fallback;
  } catch (_) {
    return fallback;
  }
};
const clone = (v) => (v === null || v === undefined ? v : structuredClone(v));

/** The value at "tracks.3.credit" / "personnel.production.2.roles". */
function at(album, p) {
  const [kind, ...rest] = p.split(".");
  if (kind === "tracks") return album.tracks[Number(rest[0]) - 1]?.[rest[1]];
  return album.personnel?.[rest[0]]?.[Number(rest[1]) - 1]?.[rest[2]];
}

// Odd-looking but right values (Back to Black's "P*Nut", In the Aeroplane Over the Sea's
// "[untitled]") aren't defects under these rules, so they're never changed.
const defectsOf = (album) => fieldDefects(album.tracks, album.personnel);

async function reimport(row) {
  const [page, text] = await resolve({ title: row.title, artist: row.artist });
  if (!text) return null;
  const { tracks, personnel } = parsePage(text, row.artist);
  return {
    page,
    tracks: tracks.map((t, i) => ({ number: i + 1, title: t.title, duration: t.duration, writer: t.writer, credit: t.credit || t.writer })),
    personnel,
  };
}

/**
 * The corrected album: live values, with only the defective ones replaced.
 * Returns { album, changed: Set<path>, notes: string[], judgement: string[] }.
 */
function correct(row, live, errors, fresh) {
  const album = { tracks: clone(live.tracks), personnel: clone(live.personnel) };
  const changed = new Set();
  const notes = [];
  const judgement = [];
  const freshErrors = new Set(fieldDefects(fresh.tracks, fresh.personnel).filter((d) => d.level === "error").map((d) => d.path));
  const bad = new Set(errors.map((d) => d.path));
  const trackErrors = errors.filter((d) => d.path.startsWith("tracks."));

  // --- tracks ---
  const sameTitles = (a, b) => norm(a.title) === norm(b.title);
  const liveLen = live.tracks.length;
  const freshLen = fresh.tracks.length;
  if (trackErrors.length && freshLen && freshLen < liveLen && !freshErrors.size) {
    const prefix = fresh.tracks.filter((t, i) => bad.has(`tracks.${i + 1}.title`) || sameTitles(t, live.tracks[i])).length;
    if (prefix === freshLen) {
      album.tracks = clone(fresh.tracks);
      changed.add("tracks");
      notes.push(`tracks replaced: ${liveLen} → ${freshLen} (dropped ${live.tracks.slice(freshLen).map((t) => t.title).join(", ")})`);
    } else {
      judgement.push(`track count differs (live ${liveLen}, Wikipedia ${freshLen}) and the titles don't line up; tracks left as they are`);
    }
  } else if (trackErrors.length && freshLen !== liveLen) {
    judgement.push(`track count differs (live ${liveLen}, Wikipedia ${freshLen}); defective track fields left as they are`);
  } else if (trackErrors.length) {
    const mismatched = live.tracks.filter((t, i) => !bad.has(`tracks.${i + 1}.title`) && !sameTitles(t, fresh.tracks[i])).length;
    if (mismatched > Math.max(1, liveLen / 5)) {
      judgement.push(`${mismatched} of ${liveLen} titles differ from Wikipedia's; per-field fixes applied anyway, check the order`);
    }
    for (const d of trackErrors) {
      const [, ns, f] = d.path.split(".");
      const i = Number(ns) - 1;
      const t = album.tracks[i];
      const n = fresh.tracks[i];
      if (f === "credit" && !bad.has(`tracks.${ns}.writer`)) {
        // Rebuild the credit from the live writer so the two still agree.
        const credit = surnameCredit(t.writer) || n.credit;
        if (credit && credit !== t.credit && !fieldDefects([{ ...t, credit }], null).some((x) => x.path.endsWith(".credit"))) {
          t.credit = credit;
          changed.add(d.path);
        }
        continue;
      }
      if (freshErrors.has(`tracks.${ns}.${f}`)) {
        judgement.push(`track ${ns} ${f}: Wikipedia's value is also defective (${clip(n[f], 60)})`);
        continue;
      }
      if (n[f] !== t[f]) {
        t[f] = n[f];
        changed.add(d.path);
      }
      if (f === "writer" && n.credit !== t.credit && !freshErrors.has(`tracks.${ns}.credit`)) {
        t.credit = n.credit;
        changed.add(`tracks.${ns}.credit`);
      }
    }
  }

  // --- personnel ---
  const personErrors = errors.filter((d) => d.path.startsWith("personnel."));
  if (personErrors.length) {
    const groups = [...new Set(personErrors.map((d) => d.path.split(".")[1]))];
    const aligned = groups.every((g) => (live.personnel?.[g] || []).length === (fresh.personnel?.[g] || []).length);
    if (aligned) {
      for (const d of personErrors) {
        const [, g, ns] = d.path.split(".");
        const i = Number(ns) - 1;
        const nEntry = fresh.personnel[g][i];
        if (freshErrors.has(`personnel.${g}.${ns}.name`) || freshErrors.has(`personnel.${g}.${ns}.roles`)) {
          judgement.push(`${d.path}: Wikipedia's entry is also defective (${clip(nEntry, 80)})`);
          continue;
        }
        for (const f of ["name", "roles"]) {
          if (album.personnel[g][i][f] !== nEntry[f]) {
            album.personnel[g][i][f] = nEntry[f];
            changed.add(`personnel.${g}.${ns}.${f}`);
          }
        }
      }
    } else if (![...freshErrors].some((p) => p.startsWith("personnel."))) {
      album.personnel = clone(fresh.personnel);
      changed.add("personnel");
      const count = (p) => `${p?.musicians?.length || 0}+${p?.production?.length || 0}`;
      notes.push(`personnel replaced (musicians+production ${count(live.personnel)} → ${count(fresh.personnel)}): ${personErrors.length} defects and the entries don't line up`);
    } else {
      judgement.push("personnel defects not fixed: entries don't line up with Wikipedia's and its personnel is defective too");
    }
  }
  return { album, changed, notes, judgement };
}

/** Every path whose value differs between two albums (whole-array replacements collapse to one path). */
function diffPaths(before, after, changed) {
  const out = [];
  if (changed.has("tracks")) out.push("tracks");
  else {
    after.tracks.forEach((t, i) => {
      for (const f of TRACK_FIELDS) if (t[f] !== before.tracks[i]?.[f]) out.push(`tracks.${i + 1}.${f}`);
    });
  }
  if (changed.has("personnel")) out.push("personnel");
  else {
    for (const g of ["musicians", "production"]) {
      (after.personnel?.[g] || []).forEach((p, i) => {
        for (const f of ["name", "roles"]) if (p[f] !== before.personnel?.[g]?.[i]?.[f]) out.push(`personnel.${g}.${i + 1}.${f}`);
      });
    }
  }
  return out;
}

// ---------- main ----------

installWikiCache();
const rows = parseJson(fs.readFileSync(dumpPath, "utf8"), null)?.[0]?.results;
if (!Array.isArray(rows)) throw new Error(`${dumpPath}: expected wrangler --json output ([0].results)`);
const now = Date.now();
const statements = [`-- Generated by ${SOURCE} from ${dumpPath} at ${new Date(now).toISOString()}.`, "-- Review before applying. Each UPDATE only applies if the album is unchanged since the dump."];
const report = [`# Album data fixes`, "", `Generated ${new Date(now).toISOString()} from \`${dumpPath}\` (${rows.length} albums).`, ""];
const skipped = [];
const judgement = [];
const fixedSlugs = [];
let defective = 0;

for (const row of [...rows].sort((a, b) => a.slug.localeCompare(b.slug))) {
  const live = { tracks: parseJson(row.tracks_json, []), personnel: parseJson(row.personnel_json, null) };
  const all = defectsOf(live);
  const errors = all.filter((d) => d.level === "error");
  const warnings = all.filter((d) => d.level === "warning");
  const manual = MANUAL[row.slug];
  if (!errors.length && !warnings.length) continue;
  if (row.track_source !== "wikipedia") {
    skipped.push(`${row.slug}: track_source '${row.track_source}' (hand-checked), ${all.length} possible defects not touched`);
    continue;
  }
  if (!errors.length && !manual) {
    skipped.push(`${row.slug}: warnings only, nothing changed`);
    for (const w of warnings) judgement.push(`${row.slug}: ${w.message}: ${clip(at(live, w.path), 100)}`);
    continue;
  }
  defective += 1;
  let result = { album: { tracks: clone(live.tracks), personnel: clone(live.personnel) }, changed: new Set(), notes: [], judgement: [] };
  let page = null;
  if (errors.length) {
    const fresh = await reimport(row);
    if (!fresh) {
      skipped.push(`${row.slug}: ${errors.length} defects but no Wikipedia page found`);
      continue;
    }
    page = fresh.page;
    result = correct(row, live, errors, fresh);
  }
  for (const p of manual ? manual(result.album) : []) result.changed.add(p);

  const fields = diffPaths(live, result.album, result.changed);
  for (const j of result.judgement) judgement.push(`${row.slug}: ${j}`);
  const remaining = defectsOf(result.album).filter((d) => d.level === "error");
  for (const d of remaining) judgement.push(`${row.slug}: still defective: ${d.message}: ${clip(at(result.album, d.path), 100)}`);
  for (const w of defectsOf(result.album).filter((d) => d.level === "warning")) {
    judgement.push(`${row.slug}: ${w.message}: ${clip(at(result.album, w.path), 100)}`);
  }
  if (!fields.length) {
    skipped.push(`${row.slug}: ${errors.length} defects, but no fix could be made`);
    continue;
  }
  // Validate (and rewrite) only the columns that change; the other keeps its live text exactly.
  const tracksChanged = fields.some((f) => f.startsWith("tracks"));
  const personnelChanged = fields.some((f) => f.startsWith("personnel"));
  const { changes, errors: invalid } = validateAlbumEdit({
    ...(tracksChanged ? { tracks: result.album.tracks } : {}),
    ...(personnelChanged ? { personnel: result.album.personnel } : {}),
  });
  if (Object.keys(invalid).length) {
    skipped.push(`${row.slug}: corrected data fails the admin validation (${clip(JSON.stringify(invalid), 120)})`);
    continue;
  }
  for (const [column, side] of [["tracks", !tracksChanged], ["personnel", !personnelChanged]]) {
    if (!side) continue;
    const { errors: liveInvalid } = validateAlbumEdit({ [column]: live[column] });
    if (Object.keys(liveInvalid).length) judgement.push(`${row.slug}: live ${column} (unchanged here) fails the admin validation: ${clip(JSON.stringify(liveInvalid), 120)}`);
  }
  const tracksJson = tracksChanged ? changes.tracks_json : row.tracks_json;
  const personnelJson = personnelChanged ? changes.personnel_json : row.personnel_json;

  const before = JSON.stringify({ tracks: live.tracks, personnel: live.personnel });
  const audit = JSON.stringify({ source: SOURCE, fields });
  const update =
    `UPDATE albums SET tracks_json = ${sql(tracksJson)}, personnel_json = ${sql(personnelJson)}, updated_at = ${now}` +
    ` WHERE slug = ${sql(row.slug)} AND updated_at = ${sql(row.updated_at)};`;
  const insert =
    "INSERT INTO album_edits (slug, admin_id, action, before_json, changes_json, created_at)" +
    ` SELECT ${sql(row.slug)}, ${sql(ADMIN_ID)}, 'update', ${sql(before)}, ${sql(audit)}, ${now} WHERE changes() = 1;`;
  for (const s of [update, insert]) {
    if (Buffer.byteLength(s) > MAX_STATEMENT_BYTES) throw new Error(`${row.slug}: statement is ${Buffer.byteLength(s)} bytes (D1's limit is 100 KB)`);
  }
  statements.push("", `-- ${row.slug} (${fields.length} fields)`, update, insert);
  fixedSlugs.push(row.slug);

  report.push(`## ${row.slug}`, "", `${row.title} – ${row.artist}${page ? ` (Wikipedia: ${page})` : ""}; ${errors.length} defects.`, "");
  for (const n of result.notes) report.push(`- **${n}**`);
  for (const f of fields) {
    if (f === "tracks" || f === "personnel") continue;
    report.push(`- \`${f}\`: ${clip(`${JSON.stringify(at(live, f) ?? null)} → ${JSON.stringify(at(result.album, f))}`)}`);
  }
  report.push("");
}

report.push("## Skipped", "", ...(skipped.length ? skipped.map((s) => `- ${s}`) : ["- none"]), "");
report.push(
  `Albums without defects (${rows.length - defective - skipped.length}) were not touched, nor were the intentional oddities (Back to Black's "P*Nut", In the Aeroplane Over the Sea's "[untitled]").`,
  ""
);
report.push("## Needs human judgement", "", ...(judgement.length ? judgement.map((s) => `- ${s}`) : ["- nothing"]), "");
report.splice(4, 0, `${defective} Wikipedia-sourced albums with defects; ${fixedSlugs.length} fixed: ${fixedSlugs.join(", ")}.`, "");

fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, "fixes.sql"), `${statements.join("\n")}\n`);
fs.writeFileSync(path.join(outDir, "fixes-report.md"), `${report.join("\n")}\n`);
console.log(`${defective} defective, ${fixedSlugs.length} fixed, ${skipped.length} skipped, ${judgement.length} for human judgement`);
console.log(`wrote ${path.join(outDir, "fixes.sql")} and ${path.join(outDir, "fixes-report.md")}`);
