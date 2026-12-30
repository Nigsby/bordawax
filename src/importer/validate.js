/**
 * @fileoverview Import validation (first ported from the retired Python importer).
 * Every album is fully prepared in memory
 * first; errors block the import, warnings are reported but don't.
 */

import { normKey } from "../../js/config.js";
import { pyRepr } from "./py.js";

export const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const MIN_COVER_PX = 300;
export const MIN_COVER_BYTES = 10_000;
const MAX_TRACKS_BEFORE_WARNING = 40;
const WIKI_MARKUP = /\[\[|\]\]|\{\{|\}\}|(?:^|\s)\*\s|\|/;
export const MAX_TITLE_CHARS = 120;
// Leftover template braces, bullets ("* a) …", "*Wonder"), HTML entities.
const MARKUP = /\{\{|\}\}|[{}]|(?:^|\s)\*|&[a-z]+;|\|/u;
const PRODUCTION_NOTE = /\bproduced by\b|\bwith additional writers\b|\bthe timings\b/iu;
const NOT_A_WRITER = /^(?:untitled\s+)?(?:hidden\s+)?track$|^hidden track$/iu;
// A full stop ending a writer, other than an abbreviation ("Jr.", "B.B.").
const TRAILING_STOP = /(?<!\b(?:Jr|Sr|St|Dr|Jnr|Snr|[A-Z]))\.$/u;

/** True when (), [] or (unless `quotes` is false) "" don't pair up. */
export function unbalanced(s, quotes = true) {
  for (const [o, c] of [["(", ")"], ["[", "]"]]) {
    let depth = 0;
    for (const ch of s) {
      if (ch === o) depth += 1;
      if (ch === c && --depth < 0) return true;
    }
    if (depth) return true;
  }
  return quotes && (s.match(/"/g) || []).length % 2 === 1;
}

/**
 * What still needs fixing on a published album, from its row as it is now (the import's own
 * warnings are a snapshot, so they'd go on reporting problems an admin has since fixed).
 * @param {{ cover_width?: number, cover_height?: number, apple_id?: string | null, tracks_json?: string, personnel_json?: string | null }} row
 * @returns {string[]}
 */
export function albumWarnings(row) {
  const out = [];
  const side = Math.min(row.cover_width || 0, row.cover_height || 0);
  if (side && side < 600) out.push(`cover is low resolution (${row.cover_width}x${row.cover_height})`);
  if (!row.apple_id) out.push("no Apple Music match, so no previews");
  const tracks = JSON.parse(row.tracks_json || "[]");
  const missingWriter = tracks.filter((t) => !t.writer).map((t, i) => t.number || i + 1);
  const missingDuration = tracks.filter((t) => !t.duration).map((t, i) => t.number || i + 1);
  if (missingWriter.length) out.push(`missing writers on tracks ${pyRepr(missingWriter)}`);
  if (missingDuration.length) out.push(`missing durations on tracks ${pyRepr(missingDuration)}`);
  const personnel = row.personnel_json ? JSON.parse(row.personnel_json) : null;
  if (!personnel?.musicians?.length && !personnel?.production?.length) out.push("no personnel found");
  return out;
}

/**
 * Field-level problems in tracks and personnel, the kind a bad parse leaves behind
 * (stray brackets in credits, production notes as writers, template leftovers).
 * Each is { path: "tracks.3.credit" | "personnel.production.2.roles", level: "error" | "warning", message }.
 * Used by validatePlan.
 * @param {{ number?: number, title?: string, duration?: string, writer?: string, credit?: string }[]} tracks
 * @param {{ musicians?: { name: string, roles: string }[], production?: { name: string, roles: string }[] } | null} personnel
 */
export function fieldDefects(tracks, personnel) {
  const out = [];
  const add = (path, level, message) => out.push({ path, level, message });
  (tracks || []).forEach((t, i) => {
    const n = i + 1;
    for (const f of ["title", "duration", "writer", "credit"]) {
      const v = String(t[f] ?? "");
      if (!v) continue;
      if (MARKUP.test(v) || WIKI_MARKUP.test(v)) add(`tracks.${n}.${f}`, "error", `leftover wiki markup in track ${n} ${f}`);
      // Titles may carry real brackets ("[untitled]") or a lone quote mark, so only credits are strict.
      if (f !== "title" && unbalanced(v)) add(`tracks.${n}.${f}`, "error", `unbalanced brackets or quotes in track ${n} ${f}`);
    }
    const title = String(t.title ?? "");
    if (title.length > MAX_TITLE_CHARS) add(`tracks.${n}.title`, "warning", `track ${n} title is over ${MAX_TITLE_CHARS} characters`);
    if (/"\s*\(|\)\s*\/\s*"/u.test(title)) add(`tracks.${n}.title`, "error", `track ${n} title has writer credits in it`);
    if (/",\s*"/u.test(title)) add(`tracks.${n}.title`, "error", `track ${n} title runs several quoted titles together`);
    if (/\bcensored\b|\bback cover\b/iu.test(title)) add(`tracks.${n}.title`, "error", `track ${n} title has a note in it`);
    const duration = String(t.duration ?? "");
    if (duration && !/^\d{1,3}:\d{2}(?::\d{2})?$/u.test(duration)) add(`tracks.${n}.duration`, "error", `track ${n} duration is not m:ss`);
    for (const f of ["writer", "credit"]) {
      const v = String(t[f] ?? "");
      if (PRODUCTION_NOTE.test(v)) add(`tracks.${n}.${f}`, "error", `track ${n} ${f} has production notes in it`);
      if (NOT_A_WRITER.test(v.trim())) add(`tracks.${n}.${f}`, "error", `track ${n} ${f} is not a writer`);
      if (TRAILING_STOP.test(v.trim())) add(`tracks.${n}.${f}`, "error", `track ${n} ${f} ends with a full stop`);
      if (/\.\s+\p{Lu}\p{Ll}*\s+\p{Ll}/u.test(v)) add(`tracks.${n}.${f}`, "error", `track ${n} ${f} has a sentence in it`);
      if (/(?:^|,\s*)\([^()]*\)(?=,|$)/u.test(v)) add(`tracks.${n}.${f}`, "error", `track ${n} ${f} has a note where a name should be`);
    }
  });
  for (const group of ["musicians", "production"]) {
    (personnel?.[group] || []).forEach((p, i) => {
      for (const f of ["name", "roles"]) {
        const v = String(p[f] ?? "");
        const path = `personnel.${group}.${i + 1}.${f}`;
        if (MARKUP.test(v) || WIKI_MARKUP.test(v)) add(path, "error", `leftover wiki markup in personnel ${p.name} ${f}`);
        // Roles quote song titles, which may contain an inch mark ("6′1"").
        else if (unbalanced(v, false)) add(path, "error", `unbalanced brackets or quotes in personnel ${p.name} ${f}`);
        else if (/[[\]]/u.test(v)) add(path, "warning", `square brackets in personnel ${p.name} ${f}`);
      }
      if (/\s(?:at|for)\s+\p{Lu}.*(?:Studios?|Records)\b/u.test(String(p.name ?? ""))) {
        add(`personnel.${group}.${i + 1}.name`, "warning", `personnel name ${p.name} has a place in it`);
      }
    });
  }
  return out;
}

/**
 * Fills plan.errors / plan.warnings. Returns true when importable.
 * @param {object} plan see planAlbum in ./index.js
 * @param {{ slugs: Set<string>, titleKeys: Set<string>, genres: Set<string>, thisYear?: number }} catalog
 *   existing album slugs, normKey(title + " " + artist) of existing albums, allowed genres
 * @returns {boolean}
 */
export function validatePlan(plan, catalog) {
  const { errors, warnings, entry, slug } = plan;
  const thisYear = catalog.thisYear ?? new Date().getUTCFullYear();

  if (!SLUG_RE.test(slug || "")) errors.push(`invalid slug ${pyRepr(slug)}`);
  if (catalog.slugs.has(slug)) errors.push(`${slug} is already in the catalogue`);
  for (const field of ["title", "artist", "genre", "label", "note"]) {
    if (!String(entry[field] ?? "").trim()) errors.push(`missing ${field}`);
  }
  if (entry.genre && !catalog.genres.has(entry.genre)) {
    errors.push(`genre ${pyRepr(entry.genre)} is not one of ${pyRepr([...catalog.genres].sort())}`);
  }
  if (!Number.isInteger(entry.year) || entry.year < 1900 || entry.year > thisYear + 1) {
    errors.push(`year looks wrong: ${pyRepr(entry.year)}`);
  }
  if (catalog.titleKeys.has(normKey(`${entry.title ?? ""} ${entry.artist ?? ""}`))) {
    errors.push("title + artist matches an album already in the catalogue");
  }

  const cover = plan.cover;
  if (!cover) {
    errors.push("no usable cover found (iTunes or Wikipedia)");
  } else {
    if (cover.data.length < MIN_COVER_BYTES) errors.push(`cover is only ${cover.data.length} bytes`);
    const why = cover.itunesNote ? ` from Wikipedia; ${cover.itunesNote}` : "";
    if (Math.min(cover.width, cover.height) < MIN_COVER_PX) {
      errors.push(`cover is too small (${cover.width}x${cover.height}${why}, need ${MIN_COVER_PX}px)`);
    } else if (Math.min(cover.width, cover.height) < 600) {
      warnings.push(`cover is low resolution (${cover.width}x${cover.height})`);
    }
    if (cover.itunesNote) warnings.push(`no Apple Music match, so no previews (${cover.itunesNote})`);
  }

  const tracks = plan.tracks.tracks;
  if (!tracks.length) {
    errors.push("no track listing found on Wikipedia");
  } else {
    const titles = tracks.map((t) => t.title.trim().toLowerCase());
    if (titles.some((t) => !t)) errors.push("a track has no title");
    const dupes = [...new Set(titles.filter((t, i) => titles.indexOf(t) !== i))].sort();
    if (dupes.length) {
      // A warning, not an error: some originals repeat a song (e.g. "San Quentin" on At San Quentin).
      warnings.push(`repeated track titles, check no bonus tracks were included: ${dupes.join(", ")}`);
    }
    const markup = [
      ...new Set(
        tracks.flatMap((tr) => ["title", "writer", "credit"].filter((f) => WIKI_MARKUP.test(tr[f] || "")).map((f) => `track ${tr.number} ${f}`))
      ),
    ].sort();
    if (markup.length) errors.push(`leftover wiki markup in ${markup.slice(0, 5).join(", ")}`);
    const seen = new Set(markup.map((m) => `leftover wiki markup in ${m}`));
    for (const d of fieldDefects(tracks, null)) {
      if (seen.has(d.message)) continue;
      seen.add(d.message);
      (d.level === "error" ? errors : warnings).push(d.message);
    }
    if (tracks.length > MAX_TRACKS_BEFORE_WARNING) warnings.push(`${tracks.length} tracks: check no deluxe/bonus discs were included`);
    const missingWriter = tracks.filter((t) => !t.writer).map((t) => t.number);
    const missingDuration = tracks.filter((t) => !t.duration).map((t) => t.number);
    if (missingWriter.length) warnings.push(`missing writers on tracks ${pyRepr(missingWriter)}`);
    if (missingDuration.length) warnings.push(`missing durations on tracks ${pyRepr(missingDuration)}`);
  }
  const personnel = plan.tracks.personnel;
  const badPeople = ["musicians", "production"].flatMap((group) =>
    personnel[group].filter((p) => WIKI_MARKUP.test(`${p.name || ""} ${p.roles || ""}`)).map((p) => p.name)
  );
  if (badPeople.length) errors.push(`leftover wiki markup in personnel: ${badPeople.slice(0, 5).join(", ")}`);
  for (const d of fieldDefects([], personnel)) {
    if (d.message.startsWith("leftover wiki markup") && badPeople.length) continue;
    (d.level === "error" ? errors : warnings).push(d.message);
  }
  if (!personnel.musicians.length && !personnel.production.length) warnings.push("no personnel found");
  // A different year usually means a different album with the same name (self-titled albums).
  if (plan.wikipedia_year && entry.year && Math.abs(plan.wikipedia_year - entry.year) > 1) {
    errors.push(`submitted year ${entry.year} differs from Wikipedia's ${plan.wikipedia_year} (${plan.page}): check the year, or that it's the right album`);
  }
  return !errors.length;
}
