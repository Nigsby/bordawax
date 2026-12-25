/**
 * @fileoverview Import validation: a JavaScript port of Catalog.validate in
 * scripts/bordawax_import/catalog.py. Every album is fully prepared in memory
 * first; errors block the import, warnings are reported but don't.
 */

import { normKey } from "../../js/config.js";
import { pyRepr } from "./py.js";

export const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const MIN_COVER_PX = 300;
export const MIN_COVER_BYTES = 10_000;
const MAX_TRACKS_BEFORE_WARNING = 40;
const WIKI_MARKUP = /\[\[|\]\]|\{\{|\}\}|(?:^|\s)\*\s|\|/;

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
    if (Math.min(cover.width, cover.height) < MIN_COVER_PX) {
      errors.push(`cover is too small (${cover.width}x${cover.height}, need ${MIN_COVER_PX}px)`);
    } else if (Math.min(cover.width, cover.height) < 600) {
      warnings.push(`cover is low resolution (${cover.width}x${cover.height})`);
    }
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
  if (!personnel.musicians.length && !personnel.production.length) warnings.push("no personnel found");
  if (plan.wikipedia_year && entry.year && Math.abs(plan.wikipedia_year - entry.year) > 1) {
    warnings.push(`submitted year ${entry.year} differs from Wikipedia's ${plan.wikipedia_year}`);
  }
  return !errors.length;
}
