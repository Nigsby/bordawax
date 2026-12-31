/**
 * @fileoverview Album importer: builds a full import plan for an approved
 * submission (Wikipedia tracks and personnel, cover) and validates it; run by the
 * import queue consumer (src/imports.js) and scripts/import_list_albums.mjs.
 */

import { fetchCover } from "./covers.js";
import { validatePlan } from "./validate.js";
import { albumDetails, norm } from "./wikipedia.js";

export { TransientError, io } from "./wikipedia.js";
export { validatePlan };

/**
 * Fetches and assembles everything for one submission (nothing is stored).
 * @param {{ id: string, title: string, artist: string, year?: number | null, album_slug: string, genre: string, label: string, note: string, page?: string | null }} sub
 *   `page` names the Wikipedia page to use instead of searching for one
 * @param {object | null} [apple] Apple match found in the admin's browser (see fetchCover)
 * @returns {Promise<object>} plan: { submission_id, slug, entry, page, wikipedia_year, cover, apple_id, tracks, subgenres, errors, warnings }
 */
export async function planAlbum(sub, apple = undefined) {
  const slug = sub.album_slug;
  const details = await albumDetails(sub.title, sub.artist, sub.year || null, sub.page || null);
  const year = sub.year || details.year;
  // Prefer Wikipedia's capitalisation when it names the same album (submissions are often typed in lower case).
  let title = sub.title.trim();
  let artist = sub.artist.trim();
  if (details.title && norm(details.title) === norm(title)) title = details.title;
  if (details.artist && norm(details.artist) === norm(artist)) artist = details.artist;
  // Wikipedia writes band names mid-sentence style ("the Rolling Stones"); a name starts capitalised.
  artist = artist.replace(/^the\s/, "The ");
  const entry = {
    artist,
    genre: sub.genre,
    // A blank label is filled from the Wikipedia infobox.
    label: (sub.label || "").trim() || details.label || "",
    note: (sub.note || "").trim(),
    title,
    year: year ? Number.parseInt(year, 10) : null,
  };
  const tracks = details.tracks.map((t, i) => ({
    number: i + 1,
    title: t.title,
    duration: t.duration,
    writer: t.writer,
    credit: t.credit || t.writer,
  }));
  const cover = await fetchCover(entry.title, entry.artist, entry.year, details.cover_url, apple);
  return {
    submission_id: sub.id,
    slug,
    entry,
    page: details.page,
    wikipedia_year: details.year,
    cover,
    apple_id: cover?.appleId ?? null,
    tracks: { slug, source: "wikipedia", tracks, personnel: details.personnel },
    subgenres: details.genres || [],
    errors: [],
    warnings: [],
  };
}
