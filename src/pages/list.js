/**
 * @fileoverview Server-rendered list pages (/list/<slug>): the Consensus Top 100,
 * each source list and (once published) the Community ranking, as plain HTML with
 * links to every album page.
 */

import { LIST_KEYS, LIST_META } from "../../js/config.js";
import { coverPath, getListView, LIST_PAGES, thumbPath } from "./catalog.js";
import { SITE_ORIGIN, escapeHtml, pageShell, truncate } from "./html.js";

const PAGE_CACHE = "public, max-age=300";
const listUrl = (slug) => `${SITE_ORIGIN}/list/${slug}`;
const albumPath = (slug) => `/album/${encodeURIComponent(slug)}`;

const NUMBER_WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];

/** The source lists in the consensus as "Apple Music, Rolling Stone, … and BBC Radio 2", and how many there are. */
function sourceLists() {
  const names = LIST_KEYS.filter((k) => k !== "community").map((k) => LIST_META[k].column);
  return { names: `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`, count: NUMBER_WORDS[names.length] || String(names.length) };
}

/**
 * Heading text, e.g. "Rolling Stone Top 100 Albums of All Time (2023)". A list whose
 * name doesn't end in "Top 100" (a listener vote, not an all-time ranking) keeps its own
 * name: "BBC Radio 2 Top 100 Favourite Albums (2013)".
 */
export function listHeading(view) {
  if (view.key === "consensus" || view.key === "community") return view.name;
  if (!/\sTop 100$/.test(view.name)) return `${view.name}${view.year ? ` (${view.year})` : ""}`;
  const base = view.name.replace(/\s+Top 100$/, "");
  return `${base} Top 100 Albums of All Time${view.year ? ` (${view.year})` : ""}`;
}

/** Search-result title, kept within ~65 characters. */
export function listTitle(view) {
  return `${truncate(listHeading(view), 52)} | Bordawax`;
}

/** Meta description (max 160 characters). */
export function listDescription(view) {
  if (!view.published) return "The Bordawax Community Top 100, built from readers' own album lists, is published once enough lists are counted.";
  const top = view.albums.slice(0, 3).map(({ album }) => album.title).join(", ");
  const lead =
    view.key === "consensus"
      ? `The 100 greatest albums of all time, combining ${sourceLists().count} album lists with a Borda count.`
      : `The full ${listHeading(view)}, ranked 1 to ${view.albums.length}.`;
  return truncate(`${lead} Led by ${top}. See how each album ranks across every list.`, 160);
}

function intro(view) {
  const { stats, albums } = view;
  if (view.key === "consensus") {
    return `The Bordawax Consensus Top 100 combines the ${sourceLists().names} album lists with a Borda count: #1 on a list earns 100 points and #100 earns 1, and each album's points are averaged across the lists. Albums that appear high on several lists rise to the top.`;
  }
  if (view.key === "community") {
    return `The Community Top 100 is built from the album lists Bordawax readers choose to count. Each counted list is scored like a Borda count, so a reader's #1 earns the most points.`;
  }
  const n = albums.length;
  const about = view.about ? `${escapeHtml(view.about)} ` : "";
  return `${about}${escapeHtml(view.name)}${view.year ? `, published in ${escapeHtml(view.year)},` : ""} ranks ${n} albums. ${stats.inTop} of them also made the Bordawax Consensus Top 100, and ${stats.onlyHere.length} ${stats.onlyHere.length === 1 ? "appears" : "appear"} on no other list.`;
}

/** schema.org ItemList (each item links to its album page) and breadcrumb. */
export function listStructuredData(view) {
  const url = listUrl(view.slug);
  return [
    {
      "@context": "https://schema.org",
      "@type": "ItemList",
      "@id": url,
      url,
      name: listHeading(view),
      itemListOrder: "https://schema.org/ItemListOrderAscending",
      numberOfItems: view.albums.length,
      itemListElement: view.albums.map(({ album, rank }) => ({
        "@type": "ListItem",
        position: rank,
        url: `${SITE_ORIGIN}${albumPath(album.slug)}`,
        name: `${album.title} – ${album.artist}`,
      })),
    },
    {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "Bordawax", item: `${SITE_ORIGIN}/` },
        { "@type": "ListItem", position: 2, name: "Lists", item: `${SITE_ORIGIN}/list/consensus` },
        { "@type": "ListItem", position: 3, name: listHeading(view), item: url },
      ],
    },
  ];
}

/**
 * Renders the body of a list page.
 * @returns {string}
 */
export function listBody(view) {
  const section = "rounded-2xl border border-zinc-800/80 bg-[#121216] p-4 sm:p-5";
  const h2 = "text-[11px] font-bold uppercase tracking-wider text-[#fa2d48]";
  const showConsensus = view.key !== "consensus";

  const rows = view.albums
    .map(({ album, rank }) => {
      const cover = thumbPath(album);
      const cr = view.consensusRank(album);
      return `<li class="flex items-center gap-3 border-b border-zinc-800/60 py-2.5 last:border-0">
          <span class="w-9 shrink-0 text-right font-mono text-sm font-black text-zinc-300">${rank}</span>
          ${cover ? `<img src="${escapeHtml(cover)}" alt="" width="48" height="48" loading="lazy" decoding="async" class="h-12 w-12 shrink-0 rounded-lg object-cover" />` : `<span class="h-12 w-12 shrink-0 rounded-lg bg-zinc-800"></span>`}
          <span class="min-w-0 flex-1">
            <a href="${albumPath(album.slug)}" class="block truncate text-sm font-semibold text-white hover:underline">${escapeHtml(album.title)}</a>
            <span class="block truncate text-xs text-zinc-400">${escapeHtml(album.artist)}${album.year ? ` &middot; ${escapeHtml(album.year)}` : ""}</span>
          </span>
          ${
            showConsensus
              ? `<span class="hidden shrink-0 text-right text-[11px] text-zinc-500 sm:block">${cr ? `Consensus <strong class="text-zinc-300">#${cr}</strong>` : "Not in the Top 100"}</span>`
              : `<span class="hidden shrink-0 text-right text-[11px] text-zinc-500 sm:block">${escapeHtml(album.consensusScore)} pts &middot; ${album.listCount} list${album.listCount === 1 ? "" : "s"}</span>`
          }
        </li>`;
    })
    .join("");

  const { stats } = view;
  const facts = [
    stats.topArtists.length
      ? `<div><h3 class="text-xs font-semibold text-zinc-300">Most-featured artists</h3><ul class="mt-1 space-y-0.5 text-sm text-zinc-400">${stats.topArtists
          .map(([artist, n]) => `<li>${escapeHtml(artist)} <span class="text-zinc-500">&middot; ${n} albums</span></li>`)
          .join("")}</ul></div>`
      : "",
    stats.decadeSpread.length
      ? `<div><h3 class="text-xs font-semibold text-zinc-300">Albums by decade</h3><ul class="mt-1 flex flex-wrap gap-1.5 text-xs">${stats.decadeSpread
          .map(([d, n]) => `<li class="rounded-full border border-zinc-700 px-2 py-0.5 text-zinc-300">${escapeHtml(d)} <span class="text-zinc-500">${n}</span></li>`)
          .join("")}</ul></div>`
      : "",
    stats.onlyHere.length
      ? `<div class="sm:col-span-2"><h3 class="text-xs font-semibold text-zinc-300">Only on this list</h3><p class="mt-1 text-sm text-zinc-400">${stats.onlyHere
          .slice(0, 12)
          .map((a) => `<a href="${albumPath(a.slug)}" class="underline-offset-2 hover:text-white hover:underline">${escapeHtml(a.title)}</a>`)
          .join(", ")}${stats.onlyHere.length > 12 ? ` and ${stats.onlyHere.length - 12} more` : ""}.</p></div>`
      : "",
  ].join("");

  const others = view.others
    .map(
      (o) => `<a href="/list/${o.slug}" class="rounded-xl border border-zinc-800/80 bg-[#121216] px-3 py-2.5 text-sm font-semibold text-zinc-200 transition hover:border-zinc-600 hover:text-white">${escapeHtml(o.name)}${o.year ? ` <span class="text-zinc-500">(${escapeHtml(o.year)})</span>` : ""}</a>`
    )
    .join("");

  return `    <nav aria-label="Breadcrumb" class="mb-4 text-xs text-zinc-500">
      <a href="/" class="hover:text-white">Bordawax</a> <span aria-hidden="true">&rsaquo;</span>
      <a href="/list/consensus" class="hover:text-white">Lists</a> <span aria-hidden="true">&rsaquo;</span>
      <span class="text-zinc-300">${escapeHtml(listHeading(view))}</span>
    </nav>

    <div class="space-y-4">
      <section class="${section}">
        <h1 class="text-2xl font-black tracking-tight text-white sm:text-3xl">${escapeHtml(listHeading(view))}</h1>
        <p class="mt-3 text-sm leading-relaxed text-zinc-300">${intro(view)}</p>
        <div class="mt-4 flex flex-wrap gap-2">
          <a href="/" class="rounded-xl bg-[#d91c37] px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-[#c01831]">Explore it in the archive</a>
          ${view.key === "consensus" ? `<a href="/#methodologySection" class="rounded-xl border border-zinc-700 px-3.5 py-2 text-xs font-semibold text-zinc-200 transition hover:text-white">How the ranking works</a>` : ""}
        </div>
      </section>

      ${
        view.published
          ? `<section class="${section}">
        <h2 class="${h2}">The full list</h2>
        <ol class="mt-2">${rows}</ol>
      </section>`
          : `<section class="${section}">
        <h2 class="${h2}">Not published yet</h2>
        <p class="mt-2 text-sm text-zinc-300">The Community Top 100 appears once enough readers count a list of at least 25 albums. <a href="/#/my-lists" class="underline hover:text-white">Build and count your own list</a> to help shape it.</p>
      </section>`
      }

      ${facts ? `<section class="${section}"><h2 class="${h2}">At a glance</h2><div class="mt-3 grid gap-4 sm:grid-cols-2">${facts}</div></section>` : ""}

      <section>
        <h2 class="${h2} mb-2">Other lists</h2>
        <div class="flex flex-wrap gap-2">${others}</div>
      </section>
    </div>`;
}

function notFoundPage(slug) {
  return pageShell({ current: "top100",
    title: "List not found | Bordawax",
    description: "This list isn't on Bordawax.",
    canonical: `${SITE_ORIGIN}/list/${encodeURIComponent(slug)}`,
    noindex: true,
    body: `    <section class="rounded-2xl border border-zinc-800/80 bg-[#121216] p-6 text-center">
      <h1 class="text-xl font-black text-white">List not found</h1>
      <p class="mt-2 text-sm text-zinc-400">Try one of these: ${Object.keys(LIST_PAGES)
        .map((s) => `<a href="/list/${s}" class="underline hover:text-white">${s}</a>`)
        .join(", ")}.</p>
    </section>`,
  });
}

/**
 * Handles GET /list/<slug>.
 * @param {Request} request
 * @param {object} env
 * @returns {Promise<Response>}
 */
export async function handleListPage(request, env) {
  const url = new URL(request.url);
  const html = (body, status, cache) =>
    new Response(body, { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": cache } });
  const match = url.pathname.match(/^\/list\/([a-z0-9-]+)\/?$/);
  if (!match) return html(notFoundPage(url.pathname.split("/")[2] || ""), 404, "public, max-age=60");
  if (url.pathname.endsWith("/")) return Response.redirect(`${url.origin}/list/${match[1]}`, 301);

  const view = await getListView(env, match[1]);
  if (!view) return html(notFoundPage(match[1]), 404, "public, max-age=60");
  const first = view.albums[0]?.album;
  const page = pageShell({ current: "top100",
    title: listTitle(view),
    description: listDescription(view),
    canonical: listUrl(view.slug),
    // An unpublished Community page has nothing to index yet.
    noindex: !view.published,
    image: first && coverPath(first) ? `${SITE_ORIGIN}${coverPath(first)}` : undefined,
    imageAlt: listHeading(view),
    structuredData: view.published ? listStructuredData(view) : [],
    body: listBody(view),
  });
  return html(page, 200, view.published ? PAGE_CACHE : "public, max-age=60");
}
