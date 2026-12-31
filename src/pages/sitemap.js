/**
 * @fileoverview /sitemap.xml generated from the catalogue: the homepage, the
 * privacy page, the list pages, the browse pages and every album page, so new albums are
 * listed automatically.
 */

import { sitemapEntries } from "./catalog.js";
import { SITE_ORIGIN, escapeHtml } from "./html.js";

/**
 * Builds the sitemap XML.
 * @param {string[]} slugs album slugs
 * @param {string | null} updated catalogue date (YYYY-MM-DD) used as lastmod
 * @returns {string}
 */
export function sitemapXml(slugs, updated, lists = [], browse = [], blog = []) {
  const lastmod = /^\d{4}-\d{2}-\d{2}$/.test(updated || "") ? updated : null;
  const url = (loc, changefreq, priority) =>
    `  <url>\n    <loc>${escapeHtml(loc)}</loc>\n${lastmod ? `    <lastmod>${lastmod}</lastmod>\n` : ""}    <changefreq>${changefreq}</changefreq>\n    <priority>${priority}</priority>\n  </url>`;
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    url(`${SITE_ORIGIN}/`, "daily", "1.0"),
    url(`${SITE_ORIGIN}/privacy`, "yearly", "0.2"),
    ...lists.map((slug) => url(`${SITE_ORIGIN}/list/${slug}`, "weekly", "0.9")),
    ...browse.map((path) => url(`${SITE_ORIGIN}${path}`, "weekly", "0.8")),
    ...blog.map((path) => url(`${SITE_ORIGIN}${path}`, "monthly", "0.6")),
    url(`${SITE_ORIGIN}/quiz`, "daily", "0.6"),
    ...slugs.map((slug) => url(`${SITE_ORIGIN}/album/${encodeURIComponent(slug)}`, "weekly", "0.7")),
    "</urlset>",
    "",
  ].join("\n");
}

/**
 * Handles GET /sitemap.xml.
 * @param {object} env
 * @returns {Promise<Response>}
 */
export async function handleSitemap(env) {
  const { slugs, lists, browse, blog, updated } = await sitemapEntries(env);
  return new Response(sitemapXml(slugs, updated, lists, browse, blog), {
    headers: { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "public, max-age=3600" },
  });
}
