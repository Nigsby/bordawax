/**
 * @fileoverview Apple Music 30-second track previews and "Listen on" links, for the
 * archive's album pop-up and the server-rendered album pages. One shared <audio> player:
 * starting a preview stops any other. Clips stream from Apple only when someone presses
 * play. Importing it does nothing unless the page loads it as
 * <script type="module" src="/js/previews.js" data-slug="…"> (the album pages).
 */

import { appleTracks, matchPreviews } from "./apple-match.js";

let audio = null;
let current = null; // { button, row }

const PLAY = `<svg viewBox="0 0 16 16" width="10" height="10" fill="currentColor" aria-hidden="true"><path d="M4 2.5v11l9-5.5z"/></svg>`;
const PAUSE = `<svg viewBox="0 0 16 16" width="10" height="10" fill="currentColor" aria-hidden="true"><path d="M4 2h3v12H4zM9 2h3v12H9z"/></svg>`;
const BUTTON =
  "preview-btn mr-2 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-zinc-700 text-zinc-300 transition hover:border-[#fa2d48] hover:text-white";

function player() {
  if (!audio) {
    audio = new Audio();
    audio.preload = "none";
    audio.addEventListener("ended", () => {
      setState(current, false);
      resetBar(current);
    });
    audio.addEventListener("pause", () => setState(current, false));
    audio.addEventListener("play", () => setState(current, true));
    audio.addEventListener("timeupdate", () => {
      const bar = current?.row?.querySelector("[data-preview-progress]");
      if (bar && audio.duration) bar.style.width = `${(audio.currentTime / audio.duration) * 100}%`;
    });
  }
  return audio;
}

function setState(entry, playing) {
  if (!entry) return;
  const { button, row, title } = entry;
  button.innerHTML = playing ? PAUSE : PLAY;
  button.classList.toggle("border-[#fa2d48]", playing);
  button.classList.toggle("bg-[#d91c37]", playing);
  button.classList.toggle("text-white", playing);
  button.setAttribute("aria-pressed", playing ? "true" : "false");
  button.setAttribute("aria-label", `${playing ? "Pause" : "Play"} 30-second preview of ${title}`);
}

function resetBar(entry) {
  const bar = entry?.row.querySelector("[data-preview-progress]");
  if (bar) bar.style.width = "0%";
}

/** Stops whatever preview is playing (e.g. when the pop-up closes). */
export function stopPreviews() {
  if (audio && !audio.paused) audio.pause();
}

function toggle(entry, url) {
  const a = player();
  if (current?.button === entry.button && !a.paused) return a.pause();
  if (current && current.button !== entry.button) {
    a.pause();
    // The pause event arrives after current has moved on, so reset the old button here.
    setState(current, false);
    resetBar(current);
  }
  current = entry;
  if (a.src !== url) a.src = url;
  a.play().catch(() => setState(entry, false));
}

// Apple's track list per album, for this page view (Apple answers 403 to our server, so the
// browser asks it directly; its search API allows any site).
const appleCache = new Map();

/** Preview URL (or null) for each of our tracks, from Apple's track list for data.appleId. */
async function previewUrls(data) {
  if (!/^\d{5,15}$/.test(String(data.appleId || "")) || !data.titles?.length) return [];
  if (!appleCache.has(data.appleId)) {
    const getJson = async (url) => {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`iTunes ${res.status}`);
      return res.json();
    };
    appleCache.set(data.appleId, appleTracks(data.appleId, getJson).catch(() => (appleCache.delete(data.appleId), [])));
  }
  return matchPreviews(data.titles.map((title) => ({ title })), await appleCache.get(data.appleId));
}

/**
 * Adds ▶ buttons to the rows of a tracklist and "Listen on" links after it.
 * @param {Element} list the tracklist; rows are its direct children, in track order
 * @param {string} slug album slug
 * @param {{ isCurrent?: () => boolean, linksTarget?: Element, titles?: string[] }} [opts]
 *   titles: track titles for the buttons' labels;
 *   isCurrent: return false to drop a late response (another album opened meanwhile);
 *   linksTarget: where to put the links (default: after the list)
 * @returns {Promise<void>}
 */
export async function attachPreviews(list, slug, opts = {}) {
  let data;
  try {
    const res = await fetch(`/api/albums/${encodeURIComponent(slug)}/previews`, { headers: { Accept: "application/json" } });
    if (!res.ok) return;
    data = await res.json();
  } catch (_) {
    return; // the static preview has no API; the tracklist simply has no previews
  }
  if (opts.isCurrent && !opts.isCurrent()) return;
  const previews = await previewUrls(data);
  if (opts.isCurrent && !opts.isCurrent()) return;
  const rows = [...list.children];
  previews.forEach((url, i) => {
    const row = rows[i];
    if (!url || !row || row.querySelector(".preview-btn")) return;
    const title = opts.titles?.[i] || row.dataset.trackTitle || `track ${i + 1}`;
    const button = document.createElement("button");
    button.type = "button";
    button.className = BUTTON;
    button.innerHTML = PLAY;
    button.setAttribute("aria-label", `Play 30-second preview of ${title}`);
    button.setAttribute("aria-pressed", "false");
    const entry = { button, row, title };
    button.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      toggle(entry, url);
    });
    (row.querySelector("[data-preview-slot]") || row).prepend(button);
    if (!row.querySelector("[data-preview-progress]")) {
      row.classList.add("relative");
      const bar = document.createElement("span");
      bar.dataset.previewProgress = "";
      bar.className = "pointer-events-none absolute bottom-0 left-0 h-px bg-[#fa2d48]/70";
      bar.style.width = "0%";
      row.append(bar);
    }
  });

  // Apple's embedded album player, so the whole album plays here: previews for everyone,
  // full tracks for visitors signed in to Apple Music in this browser.
  const target = opts.linksTarget || list.parentElement;
  target.querySelector("[data-listen-links]")?.remove();
  if (!/^\d{5,15}$/.test(String(data.appleId || ""))) return;
  const wrap = document.createElement("div");
  wrap.dataset.listenLinks = "";
  wrap.className = "mt-4";
  const frame = document.createElement("iframe");
  frame.src = `https://embed.music.apple.com/gb/album/${data.appleId}?theme=dark`;
  frame.title = `${opts.albumTitle ? `${opts.albumTitle} on ` : ""}Apple Music`;
  frame.loading = "lazy";
  frame.height = "175";
  frame.className = "block w-full overflow-hidden rounded-xl border-0 bg-transparent";
  frame.setAttribute("allow", "autoplay *; encrypted-media *; fullscreen *; clipboard-write");
  frame.setAttribute(
    "sandbox",
    "allow-forms allow-popups allow-same-origin allow-scripts allow-storage-access-by-user-activation allow-top-navigation-by-user-activation"
  );
  wrap.append(frame);
  const note = document.createElement("p");
  note.className = "mt-1 text-[10px] text-zinc-500";
  note.textContent = "Previews courtesy of Apple Music. Sign in to Apple Music in the player to hear full tracks.";
  wrap.append(note);
  target.append(wrap);
}

// Server-rendered album page: <script type="module" src="/js/previews.js" data-slug="…">.
const self = typeof document !== "undefined" ? document.currentScript || document.querySelector('script[src$="/js/previews.js"][data-slug]') : null;
if (self?.dataset.slug) {
  const list = document.querySelector("[data-tracklist]");
  if (list) attachPreviews(list, self.dataset.slug);
}
