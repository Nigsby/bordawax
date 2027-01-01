/**
 * @fileoverview Server-rendered browse pages: the catalogue by decade (/best/1970s),
 * year (/best/1977), genre (/best/hip-hop) and artist (/artist/radiohead), each ranked
 * by consensus score, plus an index of them all (/best). Plain HTML with links to every
 * album page, like the list pages.
 */

import { LIST_KEYS, LIST_META } from "../../js/config.js";
import { coverPath, getBrowseIndex, getBrowseView, thumbPath } from "./catalog.js";
import { SITE_ORIGIN, escapeHtml, pageShell, truncate } from "./html.js";

const PAGE_CACHE = "public, max-age=300";
const albumPath = (slug) => `/album/${encodeURIComponent(slug)}`;
const section = "rounded-2xl border border-zinc-800/80 bg-[#121216] p-4 sm:p-5";
const h2 = "text-[11px] font-bold uppercase tracking-wider text-[#fa2d48]";
const chip =
  "rounded-xl border border-zinc-800/80 bg-[#121216] px-3 py-2 text-sm font-semibold text-zinc-200 transition hover:border-zinc-600 hover:text-white";

/** "Apple Music, Rolling Stone, … and Pitchfork Readers" */
function sourceNames() {
  const names = LIST_KEYS.filter((k) => k !== "community").map((k) => LIST_META[k].column);
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** Page heading, matching how people search: "The Best Albums of 1977", "Radiohead Albums Ranked". */
export function browseHeading(view) {
  if (view.type === "decade") return `The Best Albums of the ${view.label}`;
  if (view.type === "year") return `The Best Albums of ${view.label}`;
  if (view.type === "genre") return `The Best ${view.label} Albums of All Time`;
  return `${view.label} Albums Ranked`;
}

/** Short name for links to the page: "1970s", "1977", "Hip-Hop", "Radiohead". */
const linkName = (p) => p.label;

export function browseTitle(view) {
  return `${truncate(browseHeading(view), 52)} | Bordawax`;
}

export function browseDescription(view) {
  const top = view.albums.slice(0, 3).map((a) => a.title).join(", ");
  const what =
    view.type === "artist"
      ? `Every ${view.label} album on Bordawax, ranked`
      : `${view.albums.length} ${view.type === "genre" ? `${view.label} albums` : `albums from ${view.type === "decade" ? "the " : ""}${view.label}`}, ranked`;
  return truncate(`${what} by how they place across six all-time album lists. Led by ${top}.`, 160);
}

function intro(view) {
  const n = view.albums.length;
  const scope =
    view.type === "artist"
      ? `The ${n} ${escapeHtml(view.label)} albums in the Bordawax catalogue`
      : view.type === "genre"
        ? `The ${n} ${escapeHtml(view.label)} albums in the Bordawax catalogue`
        : `The ${n} albums from ${view.type === "decade" ? "the " : ""}${escapeHtml(view.label)} in the Bordawax catalogue`;
  const inTop = view.inTop ? ` ${view.inTop} of them ${view.inTop === 1 ? "is" : "are"} in the Consensus Top 100.` : "";
  return `${scope}, ranked by consensus score: how highly the ${sourceNames()} lists place each album, combined with a Borda count.${inTop}`;
}

export function browseStructuredData(view) {
  const url = `${SITE_ORIGIN}${view.path}`;
  return [
    {
      "@context": "https://schema.org",
      "@type": "ItemList",
      "@id": url,
      url,
      name: browseHeading(view),
      itemListOrder: "https://schema.org/ItemListOrderAscending",
      numberOfItems: view.albums.length,
      itemListElement: view.albums.map((a, i) => ({
        "@type": "ListItem",
        position: i + 1,
        url: `${SITE_ORIGIN}${albumPath(a.slug)}`,
        name: `${a.title} – ${a.artist}`,
      })),
    },
    {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "Bordawax", item: `${SITE_ORIGIN}/` },
        { "@type": "ListItem", position: 2, name: "Browse", item: `${SITE_ORIGIN}/best` },
        { "@type": "ListItem", position: 3, name: browseHeading(view), item: url },
      ],
    },
  ];
}

export function browseBody(view) {
  const rows = view.albums
    .map((album, i) => {
      const cover = thumbPath(album);
      const cr = view.consensusRank(album);
      const lists = album.listCount
        ? `${escapeHtml(album.consensusScore)} pts &middot; ${album.listCount} list${album.listCount === 1 ? "" : "s"}`
        : "Not on a source list";
      return `<li class="flex items-center gap-3 border-b border-zinc-800/60 py-2.5 last:border-0">
          <span class="w-9 shrink-0 text-right font-mono text-sm font-black text-zinc-300">${i + 1}</span>
          ${cover ? `<img src="${escapeHtml(cover)}" alt="" width="48" height="48" loading="lazy" decoding="async" class="h-12 w-12 shrink-0 rounded-lg object-cover" />` : `<span class="h-12 w-12 shrink-0 rounded-lg bg-zinc-800"></span>`}
          <span class="min-w-0 flex-1">
            <a href="${albumPath(album.slug)}" class="block truncate text-sm font-semibold text-white hover:underline">${escapeHtml(album.title)}</a>
            <span class="block truncate text-xs text-zinc-400">${view.type === "artist" ? "" : `${escapeHtml(album.artist)} &middot; `}${album.year ? escapeHtml(album.year) : ""}${album.genre && view.type !== "genre" ? ` &middot; ${escapeHtml(album.genre)}` : ""}</span>
          </span>
          <span class="hidden shrink-0 text-right text-[11px] text-zinc-500 sm:block">${cr ? `Consensus <strong class="text-zinc-300">#${cr}</strong><br />` : ""}${lists}</span>
        </li>`;
    })
    .join("");

  const pills = (items) =>
    `<ul class="mt-1 flex flex-wrap gap-1.5 text-xs">${items
      .map(([name, n]) => `<li class="rounded-full border border-zinc-700 px-2 py-0.5 text-zinc-300">${escapeHtml(name)} <span class="text-zinc-500">${n}</span></li>`)
      .join("")}</ul>`;
  const facts = [
    view.topArtists.length
      ? `<div><h3 class="text-xs font-semibold text-zinc-300">Most-featured artists</h3><ul class="mt-1 space-y-0.5 text-sm text-zinc-400">${view.topArtists
          .map(([artist, n]) => `<li>${escapeHtml(artist)} <span class="text-zinc-500">&middot; ${n} albums</span></li>`)
          .join("")}</ul></div>`
      : "",
    view.genres.length > 1 ? `<div><h3 class="text-xs font-semibold text-zinc-300">By genre</h3>${pills(view.genres)}</div>` : "",
    view.decades.length > 1 ? `<div><h3 class="text-xs font-semibold text-zinc-300">By decade</h3>${pills(view.decades)}</div>` : "",
  ].join("");

  const related = view.related.length
    ? `<section>
        <h2 class="${h2} mb-2">${view.type === "artist" ? "More artists" : view.type === "genre" ? "Other genres" : "More years and decades"}</h2>
        <div class="flex flex-wrap gap-2">${view.related.map((p) => `<a href="${p.path}" class="${chip}">${escapeHtml(linkName(p))}</a>`).join("")}</div>
      </section>`
    : "";

  return `    <nav aria-label="Breadcrumb" class="mb-4 text-xs text-zinc-500">
      <a href="/" class="hover:text-white">Bordawax</a> <span aria-hidden="true">&rsaquo;</span>
      <a href="/best" class="hover:text-white">Browse</a> <span aria-hidden="true">&rsaquo;</span>
      <span class="text-zinc-300">${escapeHtml(browseHeading(view))}</span>
    </nav>

    <div class="space-y-4">
      <section class="${section}">
        <h1 class="text-2xl font-black tracking-tight text-white sm:text-3xl">${escapeHtml(browseHeading(view))}</h1>
        <p class="mt-3 text-sm leading-relaxed text-zinc-300">${intro(view)}</p>
        <div class="mt-4 flex flex-wrap gap-2">
          <a href="/list/consensus" class="rounded-xl bg-[#d91c37] px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-[#c01831]">The Consensus Top 100</a>
          <a href="/#methodologySection" class="rounded-xl border border-zinc-700 px-3.5 py-2 text-xs font-semibold text-zinc-200 transition hover:text-white">How the ranking works</a>
        </div>
      </section>

      <section class="${section}">
        <h2 class="${h2}">Ranked</h2>
        <ol class="mt-2">${rows}</ol>
      </section>

      ${facts ? `<section class="${section}"><h2 class="${h2}">At a glance</h2><div class="mt-3 grid gap-4 sm:grid-cols-2">${facts}</div></section>` : ""}

      ${related}
    </div>`;
}

/** /best: every browse page, by type. */
export function browseIndexBody(index) {
  const group = (title, pages, note = "") =>
    pages.length
      ? `<section class="${section}">
        <h2 class="${h2}">${title}</h2>
        ${note ? `<p class="mt-1 text-xs text-zinc-500">${note}</p>` : ""}
        <div class="mt-3 flex flex-wrap gap-2">${pages
          .map((p) => `<a href="${p.path}" class="${chip}">${escapeHtml(linkName(p))} <span class="font-normal text-zinc-500">${p.albums.length}</span></a>`)
          .join("")}</div>
      </section>`
      : "";
  return `    <nav aria-label="Breadcrumb" class="mb-4 text-xs text-zinc-500">
      <a href="/" class="hover:text-white">Bordawax</a> <span aria-hidden="true">&rsaquo;</span>
      <span class="text-zinc-300">Browse</span>
    </nav>

    <div class="space-y-4">
      <section class="${section}">
        <h1 class="text-2xl font-black tracking-tight text-white sm:text-3xl">Browse the Best Albums by Decade, Year, Genre and Artist</h1>
        <p class="mt-3 text-sm leading-relaxed text-zinc-300">Every album in the Bordawax catalogue, grouped and ranked by consensus score across the ${sourceNames()} lists.</p>
      </section>
      ${group("By decade", index.decades)}
      ${group("By genre", index.genres)}
      ${group("By year", index.years)}
      ${group("By artist", index.artists, "Artists with at least three albums in the catalogue.")}
    </div>`;
}

function notFoundPage(path) {
  return pageShell({ current: "top100",
    title: "Page not found | Bordawax",
    description: "There's no Bordawax page here.",
    canonical: `${SITE_ORIGIN}${path}`,
    noindex: true,
    body: `    <section class="rounded-2xl border border-zinc-800/80 bg-[#121216] p-6 text-center">
      <h1 class="text-xl font-black text-white">Page not found</h1>
      <p class="mt-2 text-sm text-zinc-400"><a href="/best" class="underline hover:text-white">Browse the albums by decade, year, genre and artist</a>.</p>
    </section>`,
  });
}

/**
 * Handles GET /best, /best/<decade|year|genre> and /artist/<artist>.
 * @param {Request} request
 * @param {object} env
 */
export async function handleBrowsePage(request, env) {
  const url = new URL(request.url);
  const html = (body, status, cache) => new Response(body, { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": cache } });
  if (url.pathname.length > 1 && url.pathname.endsWith("/")) return Response.redirect(`${url.origin}${url.pathname.replace(/\/+$/, "")}`, 301);

  if (url.pathname === "/best") {
    const index = await getBrowseIndex(env);
    const page = pageShell({ current: "top100",
      title: "Best Albums by Decade, Year, Genre and Artist | Bordawax",
      description: "The best albums of every decade, year and genre, and each major artist's albums ranked, by how they place across six all-time album lists.",
      canonical: `${SITE_ORIGIN}/best`,
      body: browseIndexBody(index),
    });
    return html(page, 200, PAGE_CACHE);
  }

  const match = url.pathname.match(/^\/(best|artist)\/[a-z0-9-]+$/);
  const view = match ? await getBrowseView(env, url.pathname) : null;
  // /best/radiohead or /artist/1977 are not pages: the path must match the page's type.
  if (!view || (match[1] === "artist") !== (view.type === "artist")) return html(notFoundPage(url.pathname), 404, "public, max-age=60");

  const first = view.albums[0];
  const page = pageShell({ current: "top100",
    title: browseTitle(view),
    description: browseDescription(view),
    canonical: `${SITE_ORIGIN}${view.path}`,
    image: first && coverPath(first) ? `${SITE_ORIGIN}${coverPath(first)}` : undefined,
    imageAlt: browseHeading(view),
    structuredData: browseStructuredData(view),
    body: browseBody(view),
  });
  return html(page, 200, PAGE_CACHE);
}
