/**
 * @fileoverview Blog posts, newest first. To publish one, add a module next to this file
 * (see rolling-stone-vs-pitchfork-readers.js for the shape) and list it here; it then
 * appears at /blog/<slug>, on /blog and in the sitemap after the next deploy.
 *
 * A post is { slug, title, description, published: "YYYY-MM-DD", updated?, image?: album
 * slug for the preview image, imagePath?: a site image to use instead (e.g. a chart in
 * assets/blog/), body: HTML }. Bodies are written by hand and trusted (they
 * are not user content), and use plain tags: h2, p, ul/ol, table, a, em, strong.
 */

import bestSellingAlbumsMissingFromTheLists from "./best-selling-albums-missing-from-the-lists.js";
import rollingStoneVsPitchforkReaders from "./rolling-stone-vs-pitchfork-readers.js";

export const POSTS = [bestSellingAlbumsMissingFromTheLists, rollingStoneVsPitchforkReaders].sort((a, b) => b.published.localeCompare(a.published));

/** The post with this slug, or null. */
export function findPost(slug) {
  return POSTS.find((p) => p.slug === slug) || null;
}
