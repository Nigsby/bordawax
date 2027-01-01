/**
 * @fileoverview Server-rendered album pages (/album/<slug>): plain HTML that
 * search engines and link previews can read without running JavaScript.
 */

import { getGenreStyle } from "../../js/config.js";
import { loadAlbumDetails } from "../catalog-db.js";
import { VISIBLE_SQL } from "../comments.js";
import { coverPath, getAlbumView, listSlug, thumbPath } from "./catalog.js";
import { SITE_ORIGIN, escapeHtml, isoDuration, pageShell, truncate } from "./html.js";

const COMMENTS_SHOWN = 5;
const PAGE_CACHE = "public, max-age=300";

async function readTracks(env, slug) {
  try {
    return await loadAlbumDetails(env, slug);
  } catch (_) {
    return null;
  }
}

async function latestComments(env, slug) {
  try {
    const { results } = await env.DB.prepare(
      `SELECT c.body, c.created_at, u.name FROM comments c JOIN users u ON u.id = c.user_id
        WHERE c.album_slug = ? AND ${VISIBLE_SQL} ORDER BY c.created_at DESC LIMIT ?`
    )
      .bind(slug, COMMENTS_SHOWN)
      .all();
    return results || [];
  } catch (_) {
    return [];
  }
}

const ordinal = (n) => `#${n}`;
const albumUrl = (slug) => `${SITE_ORIGIN}/album/${encodeURIComponent(slug)}`;

function formatDate(ms) {
  return new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

/** Search-result title, kept within ~65 characters. */
export function albumTitle(album) {
  const full = `${album.title} – ${album.artist}${album.year ? ` (${album.year})` : ""}`;
  return `${truncate(full, 52)} | Bordawax`;
}

// Lists that only cover some years: an album from outside them can't be on the list.
const LIST_YEARS_COVERED = { pf: [1996, 2021] };
const couldBeOn = (l, album) => !LIST_YEARS_COVERED[l.key] || !album.year || (album.year >= LIST_YEARS_COVERED[l.key][0] && album.year <= LIST_YEARS_COVERED[l.key][1]);

const NUMBER_WORDS = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
const words = (n) => NUMBER_WORDS[n] || String(n);

/** "A", "A and B", "A, B and C" */
function joinNames(names) {
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/**
 * Plain-text sentences on how the lists rank this album: its consensus place, where the
 * lists agree and disagree, and where it ranks for its year, decade, genre and artist.
 * Built from Bordawax's own data, so each album page says something no tracklist site does.
 * @returns {string[]}
 */
export function albumSummary(view) {
  const { album, rank, listCount, totalLists, lists } = view;
  const on = lists.filter((l) => l.rank !== null).sort((a, b) => a.rank - b.rank);
  const off = lists.filter((l) => l.rank === null && couldBeOn(l, album));
  const out = [];

  const onLists = listCount === totalLists ? `all ${words(totalLists)} lists` : `${words(listCount)} of the ${words(totalLists)} lists`;
  if (rank) out.push(`${album.title} is #${rank} in the Bordawax Consensus Top 100, appearing on ${onLists}.`);
  else if (listCount) out.push(`${album.title} appears on ${onLists} but is outside the Consensus Top 100.`);
  else out.push(`${album.title} isn't on any of the ${words(totalLists)} lists Bordawax combines.`);

  if (on.length === 1) {
    out.push(`It's only on the ${on[0].column} list, at #${on[0].rank}.`);
  } else if (on.length > 1) {
    const best = on[0];
    const worst = on[on.length - 1];
    if (worst.rank - best.rank >= 15) out.push(`The lists disagree: it's #${best.rank} on ${best.column} but only #${worst.rank} on ${worst.column}.`);
    else out.push(`The lists broadly agree, placing it between #${best.rank} (${best.column}) and #${worst.rank} (${worst.column}).`);
  }
  if (listCount && listCount === totalLists)
    out.push(view.onAllLists > 1 ? `It's one of only ${view.onAllLists} albums on every list.` : `It's the only album on every list.`);
  else if (listCount && off.length <= 3) out.push(`It isn't on the ${joinNames(off.map((l) => l.column))} list${off.length === 1 ? "" : "s"}.`);

  const where = (view.browse || [])
    .filter((b) => b.position && b.count > 1)
    .map((b) =>
      b.type === "year"
        ? `#${b.position} of ${b.count} albums from ${b.label}`
        : b.type === "decade"
          ? `#${b.position} of ${b.count} from the ${b.label}`
          : b.type === "genre"
            ? `#${b.position} of ${b.count} ${b.label} albums`
            : `#${b.position} of ${b.count} ${b.label} albums`
    );
  if (where.length && listCount) out.push(`On Bordawax it ranks ${joinNames(where)}.`);
  return out;
}

/** Meta description (max 160 characters): its consensus place and how the lists rank it. */
export function albumDescription(view) {
  const { album, rank, listCount, totalLists, lists } = view;
  const name = `${album.title} by ${album.artist}${album.year ? ` (${album.year})` : ""}`;
  const on = lists.filter((l) => l.rank !== null).sort((a, b) => a.rank - b.rank);
  const lead = rank
    ? `${name}: #${rank} in the Bordawax Consensus Top 100, on ${listCount === totalLists ? `all ${totalLists}` : `${listCount} of ${totalLists}`} all-time lists.`
    : listCount
      ? `${name}: on ${listCount} of ${totalLists} all-time album lists, outside the Consensus Top 100.`
      : `${name} on Bordawax.`;
  const spread =
    on.length > 1
      ? ` Ranked #${on[0].rank} by ${on[0].column}, #${on[on.length - 1].rank} by ${on[on.length - 1].column}.`
      : on.length === 1
        ? ` Ranked #${on[0].rank} by ${on[0].column}.`
        : "";
  const full = `${lead}${spread}`;
  if (full.length <= 160) {
    const room = 160 - full.length - 1;
    return album.note && album.note.length <= room ? `${full} ${album.note}` : full;
  }
  return truncate(lead, 160);
}

/** schema.org MusicAlbum (with tracks) and breadcrumb for the page. */
export function albumStructuredData(view, tracksDoc) {
  const { album } = view;
  const url = albumUrl(album.slug);
  const cover = coverPath(album);
  const tracks = Array.isArray(tracksDoc?.tracks) ? tracksDoc.tracks : [];
  const musicAlbum = {
    "@context": "https://schema.org",
    "@type": "MusicAlbum",
    "@id": url,
    url,
    name: album.title,
    byArtist: { "@type": "MusicGroup", name: album.artist },
    ...(album.year ? { datePublished: String(album.year) } : {}),
    ...(album.genre && album.genre !== "Uncategorized" ? { genre: [album.genre, ...(album.subgenres || [])] } : {}),
    ...(album.label && album.label !== "Independent" ? { recordLabel: { "@type": "Organization", name: album.label } } : {}),
    ...(cover ? { image: `${SITE_ORIGIN}${cover}` } : {}),
    ...(album.note ? { description: album.note } : {}),
    ...(tracks.length
      ? {
          numTracks: tracks.length,
          track: {
            "@type": "ItemList",
            numberOfItems: tracks.length,
            itemListElement: tracks.map((t, i) => ({
              "@type": "ListItem",
              position: i + 1,
              item: {
                "@type": "MusicRecording",
                name: t.title,
                ...(isoDuration(t.duration) ? { duration: isoDuration(t.duration) } : {}),
                byArtist: { "@type": "MusicGroup", name: album.artist },
              },
            })),
          },
        }
      : {}),
  };
  const breadcrumb = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "Bordawax", item: `${SITE_ORIGIN}/` },
      { "@type": "ListItem", position: 2, name: "Top 100 Albums", item: `${SITE_ORIGIN}/` },
      { "@type": "ListItem", position: 3, name: album.title, item: url },
    ],
  };
  return [musicAlbum, breadcrumb];
}

function albumLink(a, label) {
  return `<a href="/album/${encodeURIComponent(a.slug)}" class="group flex min-w-0 items-center gap-3 rounded-xl border border-zinc-800/80 bg-[#121216] p-2.5 transition hover:border-zinc-600">
      ${a.cover ? `<img src="${escapeHtml(a.cover)}" alt="" width="44" height="44" loading="lazy" class="h-11 w-11 shrink-0 rounded-lg object-cover" />` : ""}
      <span class="min-w-0">
        ${label ? `<span class="block text-[10px] font-semibold uppercase tracking-wider text-zinc-500">${escapeHtml(label)}</span>` : ""}
        <span class="block truncate text-sm font-semibold text-white group-hover:underline">${escapeHtml(a.title)}</span>
        <span class="block truncate text-xs text-zinc-400">${escapeHtml(a.artist)}${a.year ? ` &middot; ${escapeHtml(a.year)}` : ""}</span>
      </span>
    </a>`;
}

/**
 * Renders the body of an album page.
 * @returns {string}
 */
export function albumBody(view, tracksDoc, comments) {
  const { album, rank, score, lists, prev, next, byArtist } = view;
  const browse = view.browse || [];
  const summary = albumSummary(view);
  const cover = coverPath(album);
  const style = getGenreStyle(album.genre);
  const tracks = Array.isArray(tracksDoc?.tracks) ? tracksDoc.tracks : [];
  const musicians = tracksDoc?.personnel?.musicians || [];
  const production = tracksDoc?.personnel?.production || [];
  const withCover = (a) => ({ ...a, cover: thumbPath(a) });
  const deepLink = `/#/album/${encodeURIComponent(album.slug)}`;
  const section = "rounded-2xl border border-zinc-800/80 bg-[#121216] p-4 sm:p-5";
  const h2 = "text-[11px] font-bold uppercase tracking-wider text-[#fa2d48]";

  const rankRows = lists
    .map(
      (l) => `<li class="flex items-center justify-between gap-3 py-2">
          <a href="/list/${listSlug(l.key)}" class="text-sm text-zinc-300 underline-offset-2 hover:text-white hover:underline">${escapeHtml(l.name)}${l.year ? ` <span class="text-zinc-500">(${escapeHtml(l.year)})</span>` : ""}</a>
          ${l.rank ? `<span class="text-sm font-bold text-white">${ordinal(l.rank)}</span>` : `<span class="text-xs text-zinc-500">Not on this list</span>`}
        </li>`
    )
    .join("");

  const trackRows = tracks
    .map(
      (t, i) => `<li data-track-index="${i}" data-track-title="${escapeHtml(t.title)}" class="flex items-baseline gap-3 border-b border-zinc-800/60 py-2 last:border-0">
          <span data-preview-slot class="flex w-12 shrink-0 items-center justify-end font-mono text-xs text-zinc-500">${i + 1}</span>
          <span class="min-w-0 flex-1">
            <span class="block text-sm text-zinc-100">${escapeHtml(t.title)}</span>
            ${t.writer ? `<span class="block text-[11px] text-zinc-500">${escapeHtml(t.writer)}</span>` : ""}
          </span>
          ${t.duration ? `<span class="shrink-0 font-mono text-xs text-zinc-400">${escapeHtml(t.duration)}</span>` : ""}
        </li>`
    )
    .join("");

  const people = (rows) =>
    rows
      .map((p) => `<li class="py-1 text-sm"><span class="text-zinc-100">${escapeHtml(p.name)}</span><span class="text-zinc-500"> &middot; ${escapeHtml(p.roles || "")}</span></li>`)
      .join("");

  const commentRows = comments
    .map(
      (c) => `<li class="border-b border-zinc-800/60 py-3 last:border-0">
          <p class="text-[11px] text-zinc-500"><span class="font-semibold text-zinc-300">${escapeHtml(c.name)}</span> &middot; ${escapeHtml(formatDate(c.created_at))}</p>
          <p class="mt-1 whitespace-pre-wrap text-sm text-zinc-200">${escapeHtml(c.body)}</p>
        </li>`
    )
    .join("");

  return `    <nav aria-label="Breadcrumb" class="mb-4 text-xs text-zinc-500">
      <a href="/" class="hover:text-white">Bordawax</a> <span aria-hidden="true">&rsaquo;</span>
      <a href="/" class="hover:text-white">Top 100 Albums</a> <span aria-hidden="true">&rsaquo;</span>
      <span class="text-zinc-300">${escapeHtml(album.title)}</span>
    </nav>

    <article class="space-y-4">
      <section class="${section} flex flex-col gap-5 sm:flex-row">
        ${
          cover
            ? `<img src="${escapeHtml(cover)}" alt="${escapeHtml(`${album.title} by ${album.artist} album cover`)}" width="320" height="320" class="aspect-square w-full max-w-[320px] shrink-0 self-center rounded-xl object-cover shadow-2xl sm:self-start" />`
            : ""
        }
        <div class="min-w-0 flex-1">
          ${rank ? `<p class="text-[11px] font-bold uppercase tracking-wider text-[#fa2d48]">#${rank} in the Consensus Top 100</p>` : `<p class="text-[11px] font-bold uppercase tracking-wider text-zinc-500">Bordawax catalogue</p>`}
          <h1 class="mt-1 text-3xl font-black tracking-tight text-white sm:text-4xl">${escapeHtml(album.title)}</h1>
          <p class="mt-1 text-lg font-semibold text-zinc-300">${escapeHtml(album.artist)}</p>
          <p class="mt-3 flex flex-wrap items-center gap-2 text-xs">
            ${album.year ? `<span class="rounded-full border border-zinc-700 px-2.5 py-0.5 text-zinc-300">${escapeHtml(album.year)}</span>` : ""}
            ${album.genre ? `<span class="rounded-full px-2.5 py-0.5 font-semibold ${escapeHtml(style.pill || "bg-zinc-800 text-zinc-200")}">${escapeHtml(album.genre)}</span>` : ""}
            ${album.label ? `<span class="rounded-full border border-zinc-700 px-2.5 py-0.5 text-zinc-400">${escapeHtml(album.label)}</span>` : ""}
          </p>
          ${
            album.subgenres?.length
              ? `<p class="mt-2 text-xs text-zinc-400"><span class="sr-only">Styles: </span>${album.subgenres.map(escapeHtml).join(` <span aria-hidden="true">&middot;</span> `)}</p>`
              : ""
          }
          ${album.note ? `<p class="mt-4 text-sm leading-relaxed text-zinc-300">${escapeHtml(album.note)}</p>` : ""}
          ${summary.length ? `<p class="mt-3 text-sm leading-relaxed text-zinc-400">${summary.map(escapeHtml).join(" ")}</p>` : ""}
          <div class="mt-5 flex flex-wrap gap-2">
            <a href="${deepLink}" class="rounded-xl bg-[#d91c37] px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-[#c01831]">Open in the archive</a>
            <a href="/" class="rounded-xl border border-zinc-700 px-3.5 py-2 text-xs font-semibold text-zinc-200 transition hover:text-white">See the full Top 100</a>
          </div>
          <!-- Own it / Want it (js/collection.js); signed out, they open the album in the archive to sign in -->
          <div data-collection-buttons data-slug="${escapeHtml(album.slug)}" data-title="${escapeHtml(album.title)}" class="mt-3 flex flex-wrap gap-2"></div>
          <script type="module" src="/js/collection.js"></script>
        </div>
      </section>

      <section class="${section}">
        <h2 class="${h2}">Rankings</h2>
        <div class="mt-2 flex flex-wrap items-baseline gap-x-6 gap-y-1">
          <p class="text-2xl font-black text-white">${rank ? `#${rank}` : "Outside the Top 100"}</p>
          <p class="text-sm text-zinc-400">Consensus score <strong class="text-white">${escapeHtml(score)}</strong> &middot; on ${view.listCount} of ${view.totalLists} lists</p>
        </div>
        <ul class="mt-3 divide-y divide-zinc-800/60">${rankRows}</ul>
        <p class="mt-3 text-[11px] text-zinc-500">The consensus is a Borda count across the lists with equal weights: #1 on a list earns 100 points, #100 earns 1. <a href="/#methodologySection" class="underline hover:text-zinc-300">How it works</a>.</p>
      </section>

      ${
        tracks.length
          ? `<section class="${section}">
        <h2 class="${h2}">Tracklist</h2>
        <ol data-tracklist class="mt-2">${trackRows}</ol>
        <script type="module" src="/js/previews.js" data-slug="${escapeHtml(album.slug)}"></script>
      </section>`
          : ""
      }

      ${
        musicians.length || production.length
          ? `<section class="${section} grid gap-5 sm:grid-cols-2">
        ${musicians.length ? `<div><h2 class="${h2}">Musicians</h2><ul class="mt-2">${people(musicians)}</ul></div>` : ""}
        ${production.length ? `<div><h2 class="${h2}">Production</h2><ul class="mt-2">${people(production)}</ul></div>` : ""}
      </section>`
          : ""
      }

      <section class="${section}">
        <h2 class="${h2}">Comments</h2>
        <p class="mt-1 text-sm text-zinc-300">Ranked too high or too low? Tell us why.</p>
        ${commentRows ? `<ul class="mt-1">${commentRows}</ul>` : `<p class="mt-2 text-sm text-zinc-400">No comments yet.</p>`}
        <a href="${deepLink}" class="mt-3 inline-block text-xs font-semibold text-zinc-300 underline hover:text-white">Join the discussion</a>
      </section>

      ${
        prev || next
          ? `<nav aria-label="Neighbouring albums in the Top 100" class="grid gap-3 sm:grid-cols-2">
        ${prev ? albumLink(withCover(prev), `← #${(view.rank || 0) - 1} in the Top 100`) : "<span></span>"}
        ${next ? albumLink(withCover(next), `#${(view.rank || 0) + 1} in the Top 100 →`) : ""}
      </nav>`
          : ""
      }

      ${
        byArtist.length
          ? `<section class="${section}">
        <h2 class="${h2}">More by ${escapeHtml(album.artist)}</h2>
        <div class="mt-3 grid gap-3 sm:grid-cols-2">${byArtist.slice(0, 6).map((a) => albumLink(withCover(a), "")).join("")}</div>
      </section>`
          : ""
      }

      ${
        browse.length
          ? `<section class="${section}">
        <h2 class="${h2}">Explore more</h2>
        <div class="mt-3 flex flex-wrap gap-2">${browse
          .map((b) => {
            const text =
              b.type === "year" ? `Best albums of ${b.label}` : b.type === "decade" ? `Best albums of the ${b.label}` : b.type === "genre" ? `Best ${b.label} albums` : `${b.label} albums ranked`;
            return `<a href="${escapeHtml(b.path)}" class="rounded-xl border border-zinc-800/80 bg-[#09090b] px-3 py-2 text-sm font-semibold text-zinc-200 transition hover:border-zinc-600 hover:text-white">${escapeHtml(text)}</a>`;
          })
          .join("")}</div>
      </section>`
          : ""
      }
    </article>`;
}

function notFoundPage(slug) {
  return pageShell({ current: "top100",
    title: "Album not found | Bordawax",
    description: "This album isn't in the Bordawax catalogue.",
    canonical: `${SITE_ORIGIN}/album/${encodeURIComponent(slug)}`,
    noindex: true,
    body: `    <section class="rounded-2xl border border-zinc-800/80 bg-[#121216] p-6 text-center">
      <h1 class="text-xl font-black text-white">Album not found</h1>
      <p class="mt-2 text-sm text-zinc-400">There's no album at this address in the Bordawax catalogue.</p>
      <a href="/" class="mt-4 inline-block rounded-xl bg-[#d91c37] px-3.5 py-2 text-xs font-semibold text-white">See the Top 100</a>
    </section>`,
  });
}

/**
 * Handles GET /album/<slug>.
 * @param {Request} request
 * @param {object} env
 * @returns {Promise<Response>}
 */
export async function handleAlbumPage(request, env) {
  const url = new URL(request.url);
  const match = url.pathname.match(/^\/album\/([a-z0-9-]+)\/?$/);
  const html = (body, status, cache) =>
    new Response(body, { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": cache } });
  if (!match) return html(notFoundPage(url.pathname.split("/")[2] || ""), 404, "public, max-age=60");
  // One canonical form: no trailing slash.
  if (url.pathname.endsWith("/")) return Response.redirect(`${url.origin}/album/${match[1]}`, 301);

  const slug = match[1];
  const view = await getAlbumView(env, slug);
  if (!view) return html(notFoundPage(slug), 404, "public, max-age=60");
  const [tracksDoc, comments] = await Promise.all([readTracks(env, slug), latestComments(env, slug)]);
  const cover = coverPath(view.album);
  const page = pageShell({ current: "top100",
    title: albumTitle(view.album),
    description: albumDescription(view),
    canonical: albumUrl(slug),
    image: cover ? `${SITE_ORIGIN}${cover}` : undefined,
    imageAlt: `${view.album.title} by ${view.album.artist} album cover`,
    ogType: "music.album",
    structuredData: albumStructuredData(view, tracksDoc),
    body: albumBody(view, tracksDoc, comments),
  });
  return html(page, 200, PAGE_CACHE);
}
