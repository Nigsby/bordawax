/**
 * @fileoverview Accounts and user lists: API client, header sign-in menu, hash
 * routes (#/my-lists, #/my-lists/:id, #/u/:handle/:slug, #/admin), the list
 * editor, album suggestions, admin review, and the album-modal list picker.
 *
 * Everything here degrades gracefully: if /api is unavailable (e.g. a plain
 * static server), the account menu stays empty and the archive works as before.
 */

import { GENRE_STYLES, getGenreStyle, getInitials } from "./config.js";
import { ALL_CATALOG, CATALOG } from "./data.js";
import { getCoverUrl } from "./art.js";
import { escapeHtml, showToast } from "./ui.js";

const LOCAL_LIST_KEY = "bordawax_my_list";
const MAX_LIST_LENGTH = 100;

const account = {
  available: false,
  user: null,
  turnstileSiteKey: null,
  lists: null, // cached GET /api/lists result
  minLength: 25,
  onOpenAlbum: null,
};

const view = {
  archive: document.getElementById("archiveView"),
  account: document.getElementById("accountView"),
  area: document.getElementById("accountArea"),
};

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/**
 * Calls the Bordawax API (same origin, JSON in and out).
 * @param {string} path
 * @param {{ method?: string, body?: unknown }} [options]
 * @returns {Promise<any>}
 */
async function api(path, { method = "GET", body } = {}) {
  const res = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: body !== undefined ? { "Content-Type": "application/json" } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const type = res.headers.get("Content-Type") || "";
  const data = res.status === 204 || !type.includes("application/json") ? null : await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data?.error || `Request failed (${res.status})`);
  if (data === null && res.status !== 204) throw new ApiError(res.status, "Unexpected response from server");
  return data;
}

/**
 * Fetches the published Community ranking, or null if unavailable/unpublished.
 * Safe to call before anything else has loaded.
 * @returns {Promise<{ ranks: string[], ballotCount: number } | null>}
 */
export async function fetchCommunity() {
  try {
    const data = await api("/api/community");
    return data.published && Array.isArray(data.ranks) && data.ranks.length ? data : null;
  } catch (_) {
    return null;
  }
}

/** True when a user is signed in. */
export function isSignedIn() {
  return Boolean(account.user);
}

// ---------------------------------------------------------------------------
// Shared rendering helpers
// ---------------------------------------------------------------------------

function albumThumb(album, size = "h-10 w-10") {
  const style = getGenreStyle(album?.genre);
  const url = album ? getCoverUrl(album) : "";
  const initials = album ? getInitials(album.title, album.artist) : "?";
  return `<div class="relative ${size} shrink-0 overflow-hidden rounded-lg bg-gradient-to-br ${style.gradient} flex items-center justify-center">
    <span class="text-[10px] font-black text-white/80">${escapeHtml(initials)}</span>
    ${url ? `<img src="${escapeHtml(url)}" alt="" class="absolute inset-0 h-full w-full object-cover" loading="lazy" onerror="this.remove()" />` : ""}
  </div>`;
}

function itemLabel(item) {
  if (item.album) {
    const album = CATALOG.get(item.album);
    return album ? { title: album.title, artist: album.artist, album } : { title: item.album, artist: "", album: null };
  }
  const sub = item.submission || {};
  return { title: sub.title || "Suggested album", artist: sub.artist || "", album: null, status: sub.status || "pending" };
}

function panel(inner, extra = "") {
  return `<section class="rounded-2xl border border-zinc-800/80 bg-[#121216] p-4 sm:p-5 ${extra}">${inner}</section>`;
}

function signInButtons(redirect) {
  const q = `?redirect=${encodeURIComponent(redirect)}`;
  const local = ["localhost", "127.0.0.1"].includes(location.hostname);
  return `<div class="flex flex-wrap gap-2">
    <a href="/api/auth/google/login${q}" class="rounded-xl bg-white px-3.5 py-2 text-xs font-semibold text-zinc-900 transition hover:bg-zinc-200">Continue with Google</a>
    <a href="/api/auth/github/login${q}" class="rounded-xl border border-zinc-700 bg-zinc-900 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-zinc-800">Continue with GitHub</a>
    ${local ? `<a href="/api/auth/dev/login${q}&name=Dev%20User" class="rounded-xl border border-dashed border-zinc-700 px-3.5 py-2 text-xs font-semibold text-zinc-400 transition hover:text-white">Dev sign-in (localhost)</a>` : ""}
  </div>`;
}

function currentPath() {
  return `${location.pathname}${location.hash || ""}`;
}

function showArchive() {
  view.account.classList.add("hidden");
  view.archive.classList.remove("hidden");
}

function showAccountView(html) {
  view.archive.classList.add("hidden");
  view.account.classList.remove("hidden");
  view.account.innerHTML = html;
  window.scrollTo({ top: 0 });
}

function requireSignInView(title) {
  showAccountView(
    panel(`<h2 class="text-lg font-extrabold text-white">${escapeHtml(title)}</h2>
      <p class="mt-1 text-sm text-zinc-400">Sign in to create lists, choose the one that counts towards the Bordawax Community ranking, and suggest missing albums.</p>
      <div class="mt-4">${signInButtons(currentPath())}</div>`)
  );
}

async function loadLists(force = false) {
  if (!account.user) return [];
  if (!account.lists || force) {
    const data = await api("/api/lists");
    account.lists = data.lists;
    account.minLength = data.minLength || account.minLength;
  }
  return account.lists;
}

// ---------------------------------------------------------------------------
// Header account menu
// ---------------------------------------------------------------------------

function renderAccountArea() {
  if (!account.available) {
    view.area.innerHTML = "";
    return;
  }
  const btn =
    "inline-flex items-center gap-2 rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs font-semibold text-zinc-200 transition hover:border-zinc-600 hover:text-white";
  const menu =
    "absolute right-0 top-full z-50 mt-2 hidden w-60 rounded-xl border border-zinc-800 bg-[#121216] p-2 shadow-2xl";
  if (!account.user) {
    view.area.innerHTML = `<button id="accountMenuBtn" type="button" class="${btn}" aria-haspopup="true" aria-expanded="false">Sign in</button>
      <div id="accountMenu" class="${menu}">
        <p class="px-2 pb-2 text-[11px] text-zinc-400">Create your own lists and help shape the Community ranking.</p>
        <div class="px-2 pb-1">${signInButtons(currentPath())}</div>
      </div>`;
  } else {
    const u = account.user;
    const avatar = u.avatarUrl
      ? `<img src="${escapeHtml(u.avatarUrl)}" alt="" class="h-5 w-5 rounded-full object-cover" referrerpolicy="no-referrer" />`
      : `<span class="flex h-5 w-5 items-center justify-center rounded-full bg-zinc-700 text-[10px] font-bold">${escapeHtml(u.name.slice(0, 1).toUpperCase())}</span>`;
    const item = "block rounded-lg px-2.5 py-2 text-xs font-semibold text-zinc-200 transition hover:bg-zinc-800 hover:text-white";
    view.area.innerHTML = `<button id="accountMenuBtn" type="button" class="${btn}" aria-haspopup="true" aria-expanded="false">${avatar}<span class="hidden max-w-[10rem] truncate sm:inline">${escapeHtml(u.name)}</span></button>
      <div id="accountMenu" class="${menu}">
        <a href="#/my-lists" class="${item}">My Lists</a>
        ${u.isAdmin ? `<a href="#/admin" class="${item}">Review submissions</a>` : ""}
        <button id="signOutBtn" type="button" class="${item} w-full text-left">Sign out</button>
      </div>`;
    document.getElementById("signOutBtn").addEventListener("click", async () => {
      try {
        await api("/api/auth/logout", { method: "POST" });
      } catch (_) {}
      location.hash = "#/";
      location.reload();
    });
  }
  const toggle = document.getElementById("accountMenuBtn");
  const menuEl = document.getElementById("accountMenu");
  toggle.addEventListener("click", (e) => {
    e.stopPropagation();
    const open = menuEl.classList.toggle("hidden") === false;
    toggle.setAttribute("aria-expanded", String(open));
  });
  menuEl.addEventListener("click", (e) => {
    if (e.target.closest("a")) menuEl.classList.add("hidden");
  });
}

document.addEventListener("click", (e) => {
  const menuEl = document.getElementById("accountMenu");
  if (menuEl && !menuEl.contains(e.target) && e.target.id !== "accountMenuBtn") menuEl.classList.add("hidden");
  const picker = document.getElementById("listPicker");
  if (picker && !picker.contains(e.target) && !e.target.closest("#myListBtn")) picker.remove();
});

// ---------------------------------------------------------------------------
// My Lists overview
// ---------------------------------------------------------------------------

function readLocalList() {
  try {
    const raw = JSON.parse(localStorage.getItem(LOCAL_LIST_KEY) || "[]");
    return Array.isArray(raw) ? raw.filter((slug) => CATALOG.has(slug)) : [];
  } catch (_) {
    return [];
  }
}

async function renderMyLists() {
  if (!account.user) return requireSignInView("My Lists");
  showAccountView(panel(`<p class="text-sm text-zinc-400">Loading your lists&hellip;</p>`));
  let lists;
  try {
    lists = await loadLists(true);
  } catch (err) {
    return showAccountView(panel(`<p class="text-sm text-rose-300">${escapeHtml(err.message)}</p>`));
  }

  const local = readLocalList();
  const importBanner = local.length
    ? panel(
        `<div class="flex flex-wrap items-center justify-between gap-3">
          <p class="text-sm text-zinc-300">You saved <strong class="text-white">${local.length}</strong> album${local.length === 1 ? "" : "s"} to My List in this browser before signing in.</p>
          <div class="flex gap-2">
            <button id="importLocalBtn" class="rounded-xl bg-zinc-100 px-3 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-white">Import as a list</button>
            <button id="dismissLocalBtn" class="rounded-xl border border-zinc-700 px-3 py-2 text-xs font-semibold text-zinc-300 transition hover:text-white">Dismiss</button>
          </div>
        </div>`,
        "mb-4"
      )
    : "";

  const cards = lists.length
    ? lists
        .map((l) => {
          const pct = Math.min(100, Math.round((l.catalogAlbums / account.minLength) * 100));
          return `<a href="#/my-lists/${encodeURIComponent(l.id)}" class="block rounded-2xl border border-zinc-800/80 bg-[#121216] p-4 transition hover:border-zinc-600">
            <div class="flex items-start justify-between gap-3">
              <div class="min-w-0">
                <h3 class="truncate text-sm font-bold text-white">${escapeHtml(l.title)}</h3>
                <p class="mt-0.5 text-[11px] text-zinc-400">${l.itemCount} album${l.itemCount === 1 ? "" : "s"} &middot; ${escapeHtml(l.visibility)}</p>
              </div>
              ${l.counted ? `<span class="shrink-0 rounded-full border border-fuchsia-500/40 bg-fuchsia-500/15 px-2 py-0.5 text-[10px] font-bold text-fuchsia-200">Counted</span>` : ""}
            </div>
            <div class="mt-3 h-1.5 overflow-hidden rounded-full bg-zinc-800"><div class="h-full ${l.eligible ? "bg-fuchsia-400" : "bg-zinc-500"}" style="width:${pct}%"></div></div>
            <p class="mt-1 text-[10px] text-zinc-500">${l.eligible ? "Eligible to count" : `${l.catalogAlbums} / ${account.minLength} catalogue albums to be eligible`}</p>
          </a>`;
        })
        .join("")
    : `<p class="text-sm text-zinc-400">No lists yet. Create one below, add at least ${account.minLength} albums, and mark it as counted to add your vote to the Community ranking.</p>`;

  showAccountView(`${importBanner}
    <div class="mb-4 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h2 class="text-xl font-black text-white">My Lists</h2>
        <p class="mt-1 text-sm text-zinc-400">One list can count towards the Community ranking. It needs at least ${account.minLength} albums; shorter lists carry less weight than full 100-album lists.</p>
      </div>
      <a href="#/" class="text-xs font-semibold text-zinc-400 hover:text-white">&larr; Back to the archive</a>
    </div>
    <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">${cards}</div>
    ${panel(
      `<form id="newListForm" class="flex flex-col gap-2 sm:flex-row">
        <input id="newListTitle" maxlength="80" required placeholder="New list title, e.g. Desert Island Discs" class="flex-1 rounded-xl border border-zinc-800 bg-[#09090b] px-3 py-2 text-sm text-zinc-100 placeholder-zinc-500 outline-none focus:border-zinc-600" />
        <button class="rounded-xl bg-[#fa2d48] px-4 py-2 text-sm font-semibold text-white transition hover:bg-[#e0223d]">Create list</button>
      </form>`,
      "mt-4"
    )}`);

  document.getElementById("newListForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const title = document.getElementById("newListTitle").value.trim();
    if (!title) return;
    try {
      const { list } = await api("/api/lists", { method: "POST", body: { title } });
      account.lists = null;
      location.hash = `#/my-lists/${encodeURIComponent(list.id)}`;
    } catch (err) {
      showToast(err.message);
    }
  });

  document.getElementById("importLocalBtn")?.addEventListener("click", async () => {
    try {
      const { list } = await api("/api/lists", { method: "POST", body: { title: "My List" } });
      await api(`/api/lists/${encodeURIComponent(list.id)}/items`, {
        method: "PUT",
        body: { items: local.slice(0, MAX_LIST_LENGTH).map((album) => ({ album })) },
      });
      localStorage.removeItem(LOCAL_LIST_KEY);
      account.lists = null;
      showToast(`Imported ${Math.min(local.length, MAX_LIST_LENGTH)} albums`);
      location.hash = `#/my-lists/${encodeURIComponent(list.id)}`;
    } catch (err) {
      showToast(err.message);
    }
  });
  document.getElementById("dismissLocalBtn")?.addEventListener("click", () => {
    localStorage.removeItem(LOCAL_LIST_KEY);
    renderMyLists();
  });
}

// ---------------------------------------------------------------------------
// List editor
// ---------------------------------------------------------------------------

const editor = { list: null, saveTimer: null, turnstileToken: null };

function toPayload(items) {
  return items.map((i) => (i.album ? { album: i.album } : { submission: i.submission.id }));
}

function catalogCount(items) {
  return items.filter((i) => i.album).length;
}

function setSaveStatus(text, tone = "text-zinc-500") {
  const el = document.getElementById("saveStatus");
  if (el) {
    el.textContent = text;
    el.className = `text-[11px] ${tone}`;
  }
}

function scheduleSave() {
  clearTimeout(editor.saveTimer);
  setSaveStatus("Saving…");
  editor.saveTimer = setTimeout(saveItems, 500);
}

async function saveItems() {
  const list = editor.list;
  if (!list) return;
  try {
    const { list: saved } = await api(`/api/lists/${encodeURIComponent(list.id)}/items`, {
      method: "PUT",
      body: { items: toPayload(list.items) },
    });
    if (editor.list?.id !== saved.id) return;
    // Keep the local order: the user may have kept editing while this save was in flight.
    editor.list = { ...saved, items: editor.list.items };
    account.lists = null;
    setSaveStatus("Saved");
    renderEditorMeta();
  } catch (err) {
    setSaveStatus("Not saved", "text-rose-300");
    showToast(err.message);
    await reloadEditor(list.id);
  }
}

async function reloadEditor(id) {
  try {
    const { list } = await api(`/api/lists/${encodeURIComponent(id)}`);
    editor.list = list;
    renderEditorItems();
    renderEditorMeta();
  } catch (_) {}
}

async function patchList(changes) {
  try {
    const { list } = await api(`/api/lists/${encodeURIComponent(editor.list.id)}`, { method: "PATCH", body: changes });
    editor.list = list;
    account.lists = null;
    renderEditorMeta();
    setSaveStatus("Saved");
  } catch (err) {
    showToast(err.message);
  }
}

function renderEditorMeta() {
  const list = editor.list;
  const count = catalogCount(list.items);
  const pending = list.items.length - count;
  const eligible = count >= account.minLength;
  const meta = document.getElementById("editorMeta");
  if (!meta) return;

  const shareUrl = `${location.origin}/#/u/${encodeURIComponent(account.user.handle)}/${encodeURIComponent(list.slug)}`;
  meta.innerHTML = `
    <div class="flex flex-wrap items-center gap-2 text-[11px] text-zinc-400">
      <span><strong class="text-white">${list.items.length}</strong> / ${MAX_LIST_LENGTH} albums</span>
      ${pending ? `<span>&middot; ${pending} awaiting review (not counted yet)</span>` : ""}
    </div>
    <div class="mt-2 h-1.5 overflow-hidden rounded-full bg-zinc-800"><div class="h-full ${eligible ? "bg-fuchsia-400" : "bg-zinc-500"}" style="width:${Math.min(100, Math.round((count / account.minLength) * 100))}%"></div></div>
    <div class="mt-3 flex flex-wrap items-center justify-between gap-2">
      <p class="text-xs ${eligible ? "text-zinc-300" : "text-zinc-400"}">${
        list.counted
          ? "This is your counted list for the Community ranking."
          : eligible
            ? "Eligible to count towards the Community ranking."
            : `Add ${account.minLength - count} more catalogue album${account.minLength - count === 1 ? "" : "s"} to make this list eligible.`
      }</p>
      <button id="countedBtn" type="button" ${!eligible && !list.counted ? "disabled" : ""} class="rounded-xl border px-3 py-1.5 text-xs font-semibold transition disabled:cursor-not-allowed disabled:opacity-40 ${
        list.counted
          ? "border-fuchsia-500/50 bg-fuchsia-500/20 text-fuchsia-100 hover:bg-fuchsia-500/30"
          : "border-zinc-700 bg-zinc-900 text-zinc-200 hover:text-white"
      }">${list.counted ? "✓ Counted &middot; stop counting" : "Count this list"}</button>
    </div>
    ${
      list.visibility !== "private"
        ? `<div class="mt-3 flex items-center gap-2"><input readonly value="${escapeHtml(shareUrl)}" class="min-w-0 flex-1 rounded-lg border border-zinc-800 bg-[#09090b] px-2.5 py-1.5 text-[11px] text-zinc-400" /><button id="copyShareBtn" type="button" class="rounded-lg border border-zinc-700 px-2.5 py-1.5 text-[11px] font-semibold text-zinc-300 hover:text-white">Copy link</button></div>`
        : ""
    }`;

  document.getElementById("countedBtn").addEventListener("click", async () => {
    try {
      const { list: saved } = await api(`/api/lists/${encodeURIComponent(list.id)}/count`, {
        method: "POST",
        body: { counted: !list.counted },
      });
      editor.list = saved;
      account.lists = null;
      renderEditorMeta();
      showToast(saved.counted ? "This list now counts towards the Community ranking" : "This list no longer counts");
    } catch (err) {
      showToast(err.message);
    }
  });
  document.getElementById("copyShareBtn")?.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      showToast("Link copied");
    } catch (_) {
      showToast("Copy the link from the box");
    }
  });
}

function renderEditorItems() {
  const ol = document.getElementById("editorItems");
  if (!ol) return;
  const items = editor.list.items;
  if (!items.length) {
    ol.innerHTML = `<li class="px-2 py-6 text-center text-sm text-zinc-500">No albums yet. Search the catalogue below to add some.</li>`;
    return;
  }
  const iconBtn =
    "rounded-md px-1.5 py-1 text-xs text-zinc-500 transition hover:bg-zinc-800 hover:text-white disabled:opacity-30";
  ol.innerHTML = items
    .map((item, idx) => {
      const { title, artist, album, status } = itemLabel(item);
      return `<li draggable="true" data-idx="${idx}" class="editor-item flex items-center gap-3 rounded-lg px-2 py-1.5 hover:bg-zinc-800/40">
        <span class="w-7 shrink-0 text-right font-mono text-xs text-zinc-500">${idx + 1}</span>
        ${albumThumb(album, "h-9 w-9")}
        <div class="min-w-0 flex-1">
          <div class="truncate text-sm font-semibold text-white">${escapeHtml(title)}</div>
          <div class="truncate text-[11px] text-zinc-400">${escapeHtml(artist)}${
            status ? ` &middot; <span class="text-amber-300">${escapeHtml(status === "approved" ? "approved, awaiting import" : status)}</span>` : ""
          }</div>
        </div>
        <div class="flex shrink-0 items-center">
          <button type="button" data-move="-1" data-idx="${idx}" class="${iconBtn}" aria-label="Move up" ${idx === 0 ? "disabled" : ""}>&uarr;</button>
          <button type="button" data-move="1" data-idx="${idx}" class="${iconBtn}" aria-label="Move down" ${idx === items.length - 1 ? "disabled" : ""}>&darr;</button>
          <button type="button" data-remove="${idx}" class="${iconBtn} hover:text-rose-300" aria-label="Remove">&times;</button>
        </div>
      </li>`;
    })
    .join("");
}

function moveItem(from, to) {
  const items = editor.list.items;
  if (to < 0 || to >= items.length || from === to) return;
  const [moved] = items.splice(from, 1);
  items.splice(to, 0, moved);
  renderEditorItems();
  scheduleSave();
}

function addAlbumToEditor(slug) {
  const items = editor.list.items;
  if (items.some((i) => i.album === slug)) return showToast("Already on this list");
  if (items.length >= MAX_LIST_LENGTH) return showToast(`Lists hold up to ${MAX_LIST_LENGTH} albums`);
  items.push({ album: slug });
  renderEditorItems();
  renderEditorMeta();
  scheduleSave();
}

function renderSearchResults(query) {
  const box = document.getElementById("albumSearchResults");
  const q = query.trim().toLowerCase();
  if (!q) {
    box.innerHTML = "";
    return;
  }
  const inList = new Set(editor.list.items.filter((i) => i.album).map((i) => i.album));
  const matches = ALL_CATALOG.filter(
    (a) => !inList.has(a.slug) && `${a.title} ${a.artist} ${a.year}`.toLowerCase().includes(q)
  ).slice(0, 8);
  box.innerHTML = matches.length
    ? matches
        .map(
          (a) => `<button type="button" data-add="${escapeHtml(a.slug)}" class="flex w-full items-center gap-3 rounded-lg px-2 py-1.5 text-left transition hover:bg-zinc-800/60">
            ${albumThumb(a, "h-8 w-8")}
            <span class="min-w-0 flex-1"><span class="block truncate text-sm font-semibold text-white">${escapeHtml(a.title)}</span><span class="block truncate text-[11px] text-zinc-400">${escapeHtml(a.artist)} &middot; ${escapeHtml(a.year)}</span></span>
            <span class="text-xs font-semibold text-zinc-400">Add</span>
          </button>`
        )
        .join("")
    : `<p class="px-2 py-2 text-xs text-zinc-500">No catalogue match. Can't find it? Suggest it below.</p>`;
}

let turnstileScript = null;
function mountTurnstile(container) {
  if (!account.turnstileSiteKey || !container) return;
  const render = () =>
    window.turnstile.render(container, {
      sitekey: account.turnstileSiteKey,
      theme: "dark",
      callback: (token) => (editor.turnstileToken = token),
      "expired-callback": () => (editor.turnstileToken = null),
    });
  if (window.turnstile) return render();
  if (!turnstileScript) {
    turnstileScript = document.createElement("script");
    turnstileScript.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    turnstileScript.async = true;
    document.head.appendChild(turnstileScript);
  }
  turnstileScript.addEventListener("load", render, { once: true });
}

async function renderEditor(id) {
  if (!account.user) return requireSignInView("My Lists");
  showAccountView(panel(`<p class="text-sm text-zinc-400">Loading list&hellip;</p>`));
  try {
    editor.list = (await api(`/api/lists/${encodeURIComponent(id)}`)).list;
  } catch (err) {
    return showAccountView(
      panel(`<p class="text-sm text-rose-300">${escapeHtml(err.message)}</p><a href="#/my-lists" class="mt-3 inline-block text-xs font-semibold text-zinc-300 hover:text-white">&larr; My Lists</a>`)
    );
  }
  editor.turnstileToken = null;
  const list = editor.list;
  const input =
    "rounded-xl border border-zinc-800 bg-[#09090b] px-3 py-2 text-sm text-zinc-100 placeholder-zinc-500 outline-none focus:border-zinc-600";

  showAccountView(`
    <div class="mb-3 flex items-center justify-between gap-3">
      <a href="#/my-lists" class="text-xs font-semibold text-zinc-400 hover:text-white">&larr; My Lists</a>
      <span id="saveStatus" class="text-[11px] text-zinc-500"></span>
    </div>
    ${panel(`
      <div class="flex flex-col gap-2 sm:flex-row sm:items-center">
        <input id="listTitleInput" maxlength="80" value="${escapeHtml(list.title)}" aria-label="List title" class="${input} flex-1 text-base font-bold" />
        <select id="listVisibility" aria-label="Visibility" class="${input}">
          ${["private", "unlisted", "public"].map((v) => `<option value="${v}" ${list.visibility === v ? "selected" : ""}>${v[0].toUpperCase()}${v.slice(1)}</option>`).join("")}
        </select>
        <button id="deleteListBtn" type="button" class="rounded-xl border border-zinc-800 px-3 py-2 text-xs font-semibold text-zinc-400 transition hover:border-rose-500/50 hover:text-rose-300">Delete</button>
      </div>
      <div id="editorMeta" class="mt-3"></div>
    `)}
    ${panel(`
      <div class="mb-2 flex items-center justify-between">
        <h3 class="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">Ranking</h3>
        <span class="text-[11px] text-zinc-500">Drag to reorder, or use the arrows</span>
      </div>
      <ol id="editorItems" class="space-y-0.5"></ol>
    `, "mt-3")}
    ${panel(`
      <h3 class="text-[10px] font-semibold uppercase tracking-wider text-zinc-500">Add albums</h3>
      <input id="albumSearch" type="search" autocomplete="off" placeholder="Search the catalogue by title, artist or year&hellip;" class="${input} mt-2 w-full" />
      <div id="albumSearchResults" class="mt-2 space-y-0.5"></div>
      <details class="group mt-3 border-t border-zinc-800/80 pt-3">
        <summary class="cursor-pointer list-none text-xs font-semibold text-zinc-400 transition hover:text-white">+ Suggest an album that isn't in the catalogue</summary>
        <form id="suggestForm" class="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
          <input name="title" maxlength="150" required placeholder="Album title" class="${input}" />
          <input name="artist" maxlength="150" required placeholder="Artist" class="${input}" />
          <input name="year" type="number" min="1900" max="2100" placeholder="Year (optional)" class="${input}" />
          <input name="notes" maxlength="500" placeholder="Notes for the reviewer (optional)" class="${input}" />
          <div id="turnstileBox" class="sm:col-span-2"></div>
          <div class="flex items-center justify-between gap-3 sm:col-span-2">
            <p class="text-[11px] text-zinc-500">Suggestions are reviewed before joining the catalogue. Until then they sit on your list but don't count.</p>
            <button class="shrink-0 rounded-xl bg-zinc-100 px-3.5 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-white">Suggest &amp; add</button>
          </div>
        </form>
      </details>
    `, "mt-3")}`);

  renderEditorMeta();
  renderEditorItems();

  const titleInput = document.getElementById("listTitleInput");
  titleInput.addEventListener("change", () => {
    const title = titleInput.value.trim();
    if (title && title !== editor.list.title) patchList({ title });
    else titleInput.value = editor.list.title;
  });
  document.getElementById("listVisibility").addEventListener("change", (e) => patchList({ visibility: e.target.value }));
  document.getElementById("deleteListBtn").addEventListener("click", async () => {
    if (!confirm(`Delete “${editor.list.title}”? This can't be undone.`)) return;
    try {
      await api(`/api/lists/${encodeURIComponent(editor.list.id)}`, { method: "DELETE" });
      account.lists = null;
      editor.list = null;
      showToast("List deleted");
      location.hash = "#/my-lists";
    } catch (err) {
      showToast(err.message);
    }
  });

  const ol = document.getElementById("editorItems");
  ol.addEventListener("click", (e) => {
    const move = e.target.closest("[data-move]");
    if (move) {
      const idx = Number(move.dataset.idx);
      return moveItem(idx, idx + Number(move.dataset.move));
    }
    const remove = e.target.closest("[data-remove]");
    if (remove) {
      editor.list.items.splice(Number(remove.dataset.remove), 1);
      renderEditorItems();
      renderEditorMeta();
      scheduleSave();
    }
  });
  let dragFrom = null;
  ol.addEventListener("dragstart", (e) => {
    const li = e.target.closest(".editor-item");
    if (!li) return;
    dragFrom = Number(li.dataset.idx);
    e.dataTransfer.effectAllowed = "move";
    li.classList.add("opacity-50");
  });
  ol.addEventListener("dragover", (e) => {
    if (dragFrom !== null) e.preventDefault();
  });
  ol.addEventListener("drop", (e) => {
    e.preventDefault();
    const li = e.target.closest(".editor-item");
    if (li && dragFrom !== null) moveItem(dragFrom, Number(li.dataset.idx));
    dragFrom = null;
  });
  ol.addEventListener("dragend", () => {
    dragFrom = null;
    ol.querySelectorAll(".opacity-50").forEach((n) => n.classList.remove("opacity-50"));
  });

  const search = document.getElementById("albumSearch");
  search.addEventListener("input", () => renderSearchResults(search.value));
  document.getElementById("albumSearchResults").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-add]");
    if (!btn) return;
    addAlbumToEditor(btn.dataset.add);
    renderSearchResults(search.value);
  });

  mountTurnstile(document.getElementById("turnstileBox"));
  document.getElementById("suggestForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const form = e.target;
    if (editor.list.items.length >= MAX_LIST_LENGTH) return showToast(`Lists hold up to ${MAX_LIST_LENGTH} albums`);
    const body = {
      title: form.title.value,
      artist: form.artist.value,
      year: form.year.value,
      notes: form.notes.value,
      turnstileToken: editor.turnstileToken,
    };
    try {
      const { submission } = await api("/api/submissions", { method: "POST", body });
      editor.list.items.push({ submission });
      form.reset();
      editor.turnstileToken = null;
      if (window.turnstile) window.turnstile.reset();
      renderEditorItems();
      renderEditorMeta();
      scheduleSave();
      showToast("Thanks! Your suggestion is awaiting review");
    } catch (err) {
      showToast(err.message);
    }
  });
}

// ---------------------------------------------------------------------------
// Public list page
// ---------------------------------------------------------------------------

async function renderPublicList(handle, slug) {
  showAccountView(panel(`<p class="text-sm text-zinc-400">Loading list&hellip;</p>`));
  try {
    const { list } = await api(`/api/u/${encodeURIComponent(handle)}/${encodeURIComponent(slug)}`);
    showAccountView(`
      <a href="#/" class="text-xs font-semibold text-zinc-400 hover:text-white">&larr; Back to the archive</a>
      ${panel(`
        <h2 class="text-xl font-black text-white">${escapeHtml(list.title)}</h2>
        <p class="mt-1 text-sm text-zinc-400">A list by ${escapeHtml(list.owner.name)} &middot; ${list.items.length} albums${list.counted ? " &middot; counts towards the Community ranking" : ""}</p>
        <ol class="mt-4 space-y-0.5">
          ${list.items
            .map((item, idx) => {
              const { title, artist, album } = itemLabel(item);
              const inner = `<span class="w-7 shrink-0 text-right font-mono text-xs text-zinc-500">${idx + 1}</span>${albumThumb(album, "h-9 w-9")}<span class="min-w-0 flex-1"><span class="block truncate text-sm font-semibold text-white">${escapeHtml(title)}</span><span class="block truncate text-[11px] text-zinc-400">${escapeHtml(artist)}</span></span>`;
              return album
                ? `<li><button type="button" data-open="${escapeHtml(album.slug)}" class="flex w-full items-center gap-3 rounded-lg px-2 py-1.5 text-left transition hover:bg-zinc-800/40">${inner}</button></li>`
                : `<li class="flex items-center gap-3 px-2 py-1.5">${inner}</li>`;
            })
            .join("")}
        </ol>
      `, "mt-3")}`);
    view.account.querySelector("ol")?.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-open]");
      if (btn && account.onOpenAlbum) account.onOpenAlbum(btn.dataset.open);
    });
  } catch (err) {
    showAccountView(panel(`<p class="text-sm text-rose-300">${escapeHtml(err.status === 404 ? "This list doesn't exist or isn't shared." : err.message)}</p>`));
  }
}

// ---------------------------------------------------------------------------
// Admin review
// ---------------------------------------------------------------------------

async function renderAdmin(status = "pending") {
  if (!account.user) return requireSignInView("Review submissions");
  if (!account.user.isAdmin) return showAccountView(panel(`<p class="text-sm text-zinc-400">Only the site admin can review submissions.</p>`));
  showAccountView(panel(`<p class="text-sm text-zinc-400">Loading submissions&hellip;</p>`));
  let data;
  try {
    data = await api(`/api/admin/submissions?status=${encodeURIComponent(status)}`);
  } catch (err) {
    return showAccountView(panel(`<p class="text-sm text-rose-300">${escapeHtml(err.message)}</p>`));
  }
  const genres = data.genres || Object.keys(GENRE_STYLES);
  const input =
    "rounded-lg border border-zinc-800 bg-[#09090b] px-2.5 py-1.5 text-xs text-zinc-100 placeholder-zinc-500 outline-none focus:border-zinc-600";
  const tab = (s, label) =>
    `<button type="button" data-status="${s}" class="rounded-lg px-3 py-1.5 text-xs font-semibold transition ${s === status ? "bg-zinc-800 text-white" : "text-zinc-400 hover:text-white"}">${label}</button>`;
  const slugGuess = (s) =>
    `${s.title} ${s.artist}`
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/&/g, " and ")
      .replace(/'/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");

  const cards = data.submissions.length
    ? data.submissions
        .map(
          (s) => `<article data-id="${escapeHtml(s.id)}" class="rounded-2xl border border-zinc-800/80 bg-[#121216] p-4">
          <div class="flex flex-wrap items-baseline justify-between gap-2">
            <h3 class="text-sm font-bold text-white">${escapeHtml(s.title)} <span class="font-normal text-zinc-400">&middot; ${escapeHtml(s.artist)}${s.year ? ` &middot; ${escapeHtml(s.year)}` : ""}</span></h3>
            <span class="text-[11px] text-zinc-500">by @${escapeHtml(s.submitted_by_handle)} &middot; on ${s.list_count} list${s.list_count === 1 ? "" : "s"}</span>
          </div>
          ${s.notes ? `<p class="mt-1 text-xs text-zinc-400">“${escapeHtml(s.notes)}”</p>` : ""}
          ${
            status === "pending"
              ? `<form class="approve-form mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <input name="albumSlug" value="${escapeHtml(s.album_slug || slugGuess(s))}" aria-label="Album slug" class="${input} font-mono" />
                  <select name="genre" required aria-label="Genre" class="${input}"><option value="">Genre&hellip;</option>${genres.map((g) => `<option value="${escapeHtml(g)}">${escapeHtml(g)}</option>`).join("")}</select>
                  <input name="label" required maxlength="120" placeholder="Record label" class="${input}" />
                  <input name="note" required maxlength="400" placeholder="Archive note (one line)" class="${input}" />
                  <div class="flex justify-end gap-2 sm:col-span-2">
                    <button type="button" class="reject-btn rounded-lg border border-zinc-700 px-3 py-1.5 text-xs font-semibold text-zinc-300 hover:border-rose-500/50 hover:text-rose-300">Reject</button>
                    <button class="rounded-lg bg-emerald-500/90 px-3 py-1.5 text-xs font-semibold text-black hover:bg-emerald-400">Approve</button>
                  </div>
                </form>`
              : `<p class="mt-2 text-[11px] text-zinc-500">${
                  s.album_slug ? `Slug <code class="text-zinc-300">${escapeHtml(s.album_slug)}</code> &middot; ${escapeHtml(s.genre || "")} &middot; ${escapeHtml(s.label || "")}` : ""
                }${s.reject_reason ? `Reason: ${escapeHtml(s.reject_reason)}` : ""}</p>`
          }
        </article>`
        )
        .join("")
    : `<p class="text-sm text-zinc-400">Nothing ${escapeHtml(status)}.</p>`;

  showAccountView(`
    <div class="mb-4 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h2 class="text-xl font-black text-white">Review submissions</h2>
        <p class="mt-1 text-sm text-zinc-400">Approved albums are imported with <code class="text-zinc-300">scripts/import_albums.py</code>, which fetches the cover, tracks and credits, validates them and updates the catalogue.</p>
      </div>
      <button id="rebuildCommunityBtn" type="button" class="rounded-xl border border-fuchsia-500/40 bg-fuchsia-500/10 px-3 py-2 text-xs font-semibold text-fuchsia-200 hover:bg-fuchsia-500/20">Rebuild Community now</button>
    </div>
    <div class="mb-3 inline-flex rounded-xl border border-zinc-800 bg-[#09090b] p-1">
      ${tab("pending", "Pending")}${tab("approved", "Approved")}${tab("rejected", "Rejected")}${tab("imported", "Imported")}
    </div>
    <div class="space-y-3">${cards}</div>`);

  view.account.querySelectorAll("[data-status]").forEach((btn) =>
    btn.addEventListener("click", () => renderAdmin(btn.dataset.status))
  );
  document.getElementById("rebuildCommunityBtn").addEventListener("click", async () => {
    try {
      const r = await api("/api/admin/community/rebuild", { method: "POST" });
      showToast(r.published ? `Community rebuilt from ${r.ballotCount} lists` : `Only ${r.ballotCount} eligible lists so far, not published yet`);
    } catch (err) {
      showToast(err.message);
    }
  });
  view.account.querySelectorAll(".approve-form").forEach((form) => {
    const id = form.closest("article").dataset.id;
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        const r = await api(`/api/admin/submissions/${encodeURIComponent(id)}/approve`, {
          method: "POST",
          body: { albumSlug: form.albumSlug.value, genre: form.genre.value, label: form.label.value, note: form.note.value },
        });
        showToast(`Approved as ${r.albumSlug}`);
        renderAdmin(status);
      } catch (err) {
        showToast(err.message);
      }
    });
    form.querySelector(".reject-btn").addEventListener("click", async () => {
      const reason = prompt("Reason for rejecting (shown to the submitter):", "");
      if (reason === null) return;
      try {
        await api(`/api/admin/submissions/${encodeURIComponent(id)}/reject`, { method: "POST", body: { reason } });
        showToast("Rejected");
        renderAdmin(status);
      } catch (err) {
        showToast(err.message);
      }
    });
  });
}

// ---------------------------------------------------------------------------
// Album modal: save to one of your lists
// ---------------------------------------------------------------------------

/**
 * Updates the modal's My List button for signed-in users (membership across
 * their lists). Signed-out visitors keep the browser-only My List behaviour.
 * @param {object} album
 * @returns {Promise<void>}
 */
export async function syncModalListButton(album) {
  if (!account.user || !album) return;
  const label = document.getElementById("myListLabel");
  const icon = document.getElementById("myListIcon");
  const btn = document.getElementById("myListBtn");
  label.textContent = "Save to a list";
  icon.textContent = "+";
  try {
    const lists = await loadLists();
    const n = lists.filter((l) => l.items.some((i) => i.album === album.slug)).length;
    label.textContent = n ? `In ${n} list${n === 1 ? "" : "s"}` : "Save to a list";
    icon.textContent = n ? "✓" : "+";
    btn.setAttribute("aria-pressed", String(n > 0));
  } catch (_) {}
}

async function toggleAlbumInList(list, album, add) {
  const items = list.items.filter((i) => i.album !== album.slug);
  if (add) {
    if (items.length >= MAX_LIST_LENGTH) throw new Error(`“${list.title}” is full (${MAX_LIST_LENGTH} albums)`);
    items.push({ album: album.slug });
  }
  await api(`/api/lists/${encodeURIComponent(list.id)}/items`, { method: "PUT", body: { items } });
  list.items = items;
}

/**
 * Opens a small picker under the modal's My List button for adding/removing
 * the album from the signed-in user's lists (or creating a new list).
 * @param {object} album
 * @param {HTMLElement} anchor
 * @returns {Promise<void>}
 */
export async function openListPicker(album, anchor) {
  document.getElementById("listPicker")?.remove();
  const picker = document.createElement("div");
  picker.id = "listPicker";
  picker.className =
    "absolute z-20 w-64 rounded-xl border border-zinc-700 bg-[#121216] p-2 text-left shadow-2xl";
  picker.style.top = `${anchor.offsetTop + anchor.offsetHeight + 6}px`;
  picker.style.left = `${anchor.offsetLeft}px`;
  picker.innerHTML = `<p class="px-2 py-1.5 text-[11px] text-zinc-400">Loading your lists&hellip;</p>`;
  (anchor.offsetParent || anchor.parentElement).appendChild(picker);

  const render = (lists) => {
    picker.innerHTML = `
      <div class="max-h-56 overflow-y-auto">
        ${
          lists.length
            ? lists
                .map(
                  (l) => `<label class="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-xs text-zinc-200 hover:bg-zinc-800">
                    <input type="checkbox" data-list="${escapeHtml(l.id)}" ${l.items.some((i) => i.album === album.slug) ? "checked" : ""} class="accent-[#fa2d48]" />
                    <span class="min-w-0 flex-1 truncate">${escapeHtml(l.title)}</span>
                    ${l.counted ? `<span class="text-[10px] text-fuchsia-300">counted</span>` : ""}
                  </label>`
                )
                .join("")
            : `<p class="px-2 py-1.5 text-[11px] text-zinc-400">You don't have any lists yet.</p>`
        }
      </div>
      <form class="mt-1 flex gap-1.5 border-t border-zinc-800 pt-2">
        <input maxlength="80" required placeholder="New list&hellip;" class="min-w-0 flex-1 rounded-lg border border-zinc-800 bg-[#09090b] px-2 py-1 text-xs text-zinc-100 placeholder-zinc-500 outline-none focus:border-zinc-600" />
        <button class="rounded-lg bg-zinc-100 px-2 py-1 text-xs font-semibold text-zinc-950">Add</button>
      </form>
      <a href="#/my-lists" class="mt-1 block rounded-lg px-2 py-1.5 text-[11px] font-semibold text-zinc-400 hover:text-white">Manage my lists &rarr;</a>`;

    picker.querySelectorAll("input[type=checkbox]").forEach((box) =>
      box.addEventListener("change", async () => {
        const list = account.lists.find((l) => l.id === box.dataset.list);
        box.disabled = true;
        try {
          await toggleAlbumInList(list, album, box.checked);
          showToast(box.checked ? `Added to “${list.title}”` : `Removed from “${list.title}”`);
        } catch (err) {
          box.checked = !box.checked;
          showToast(err.message);
        }
        box.disabled = false;
        syncModalListButton(album);
      })
    );
    picker.querySelector("form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const title = e.target.querySelector("input").value.trim();
      if (!title) return;
      try {
        const { list } = await api("/api/lists", { method: "POST", body: { title } });
        await api(`/api/lists/${encodeURIComponent(list.id)}/items`, { method: "PUT", body: { items: [{ album: album.slug }] } });
        account.lists = null;
        render(await loadLists());
        syncModalListButton(album);
        showToast(`Created “${list.title}”`);
      } catch (err) {
        showToast(err.message);
      }
    });
  };

  try {
    render(await loadLists());
  } catch (err) {
    picker.innerHTML = `<p class="px-2 py-1.5 text-[11px] text-rose-300">${escapeHtml(err.message)}</p>`;
  }
}

/** Closes the list picker (e.g. when the modal closes). */
export function closeListPicker() {
  document.getElementById("listPicker")?.remove();
}

// ---------------------------------------------------------------------------
// Router & init
// ---------------------------------------------------------------------------

function route() {
  const parts = location.hash.replace(/^#\/?/, "").split("/").filter(Boolean).map(decodeURIComponent);
  if (!parts.length) return showArchive();
  if (!account.available) {
    return showAccountView(panel(`<p class="text-sm text-zinc-400">Accounts aren't available on this server.</p><a href="#/" class="mt-3 inline-block text-xs font-semibold text-zinc-300 hover:text-white">&larr; Back to the archive</a>`));
  }
  if (parts[0] === "my-lists" && parts.length === 1) return renderMyLists();
  if (parts[0] === "my-lists" && parts.length === 2) return renderEditor(parts[1]);
  if (parts[0] === "u" && parts.length === 3) return renderPublicList(parts[1], parts[2]);
  if (parts[0] === "admin") return renderAdmin();
  return showArchive();
}

/**
 * Loads the signed-in user (if the API is reachable), renders the header
 * menu, and starts the hash router. Call after the catalogue has loaded.
 * @param {{ onOpenAlbum?: (slug: string) => void }} [options]
 * @returns {Promise<void>}
 */
export async function initAccount({ onOpenAlbum } = {}) {
  account.onOpenAlbum = onOpenAlbum || null;
  try {
    const me = await api("/api/me");
    account.available = true;
    account.user = me.user;
    account.turnstileSiteKey = me.turnstileSiteKey || null;
  } catch (_) {
    account.available = false;
  }
  renderAccountArea();
  window.addEventListener("hashchange", () => {
    closeListPicker();
    route();
  });
  route();
}
