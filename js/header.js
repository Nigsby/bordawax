/**
 * @fileoverview The header on server-rendered pages (album, list, browse, blog and quiz pages;
 * markup from siteHeader in src/pages/html.js): fills in the account menu (or Sign in) and the
 * My Lists count, the same as the homepage's header does (js/account.js).
 */

import { onCollectionChange } from "./collection.js";
import { COLLECTION_KEY, LIST_KEY, carriedText, carryOver, notify, readJson } from "./guest.js";

const area = document.getElementById("accountArea");
const count = document.getElementById("myListsCount");

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const btn =
  "inline-flex items-center gap-2 whitespace-nowrap rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs font-semibold text-zinc-200 transition hover:border-zinc-600 hover:text-white";

async function getJson(path) {
  const res = await fetch(path, { credentials: "same-origin", headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(String(res.status));
  return res.json();
}

/** "12 Albums · 3 Lists", as on the homepage: ranked lists plus Owned and Wish list once they hold an album. */
function showCount(albums, lists) {
  const parts = [];
  if (albums) parts.push(plural(albums, "Album"));
  if (lists || !albums) parts.push(plural(lists, "List"));
  count.textContent = parts.join(" · ");
  count.classList.toggle("is-empty", !albums && !lists);
}

/** Guests: My List and Own it / Want it, kept in this browser (js/guest.js). */
function guestCount() {
  const list = readJson(LIST_KEY, []);
  const collection = readJson(COLLECTION_KEY, {});
  const albums = new Set([...(Array.isArray(list) ? list : []), ...[...(collection.owned || []), ...(collection.wanted || [])].map((x) => x.album)]);
  showCount(albums.size, 0);
}

async function memberCount() {
  const [lists, collection] = await Promise.all([getJson("/api/lists"), getJson("/api/collection").catch(() => ({ owned: [], wanted: [] }))]);
  const collected = [collection.owned || [], collection.wanted || []].map((c) => c.map((x) => x.album));
  const albums = new Set([...lists.lists.flatMap((l) => l.items.filter((i) => i.album).map((i) => i.album)), ...collected.flat()]);
  showCount(albums.size, lists.lists.length + collected.filter((c) => c.length).length);
}

function signedOut() {
  // Back to this page after signing in (the homepage's sign-in view handles both email and OAuth).
  const here = `${location.pathname}${location.search}`;
  area.innerHTML = `<a href="/#/sign-in/next/${encodeURIComponent(here)}" class="${btn}">Sign in</a>`;
  guestCount();
  // Own it / Want it on this page.
  onCollectionChange(guestCount);
}

function signedIn(u) {
  const avatar = u.avatarUrl
    ? `<img src="${esc(u.avatarUrl)}" alt="" class="h-5 w-5 rounded-full object-cover" referrerpolicy="no-referrer" />`
    : `<span class="flex h-5 w-5 items-center justify-center rounded-full bg-zinc-700 text-[10px] font-bold">${esc((u.name || "?").slice(0, 1).toUpperCase())}</span>`;
  const item = "block rounded-lg px-2.5 py-2 text-xs font-semibold text-zinc-200 transition hover:bg-zinc-800 hover:text-white";
  area.innerHTML = `<button id="accountMenuBtn" type="button" class="${btn}" aria-haspopup="true" aria-expanded="false" aria-label="Account menu for ${esc(u.name)}">${avatar}<span class="hidden max-w-[10rem] truncate sm:inline">${esc(u.name)}</span></button>
    <div id="accountMenu" class="absolute right-0 top-full z-50 mt-2 hidden w-60 rounded-xl border border-zinc-800 bg-[#121216] p-2 shadow-2xl">
      <a href="/#/my-lists" class="${item}">My Lists</a>
      <a href="/#/account" class="${item}">Account</a>
      ${u.isAdmin ? `<a href="/#/admin" class="${item}">Admin</a>` : ""}
      <button id="signOutBtn" type="button" class="${item} w-full text-left">Sign out</button>
    </div>`;
  const toggle = document.getElementById("accountMenuBtn");
  const menu = document.getElementById("accountMenu");
  const setOpen = (open) => {
    menu.classList.toggle("hidden", !open);
    toggle.setAttribute("aria-expanded", String(open));
  };
  toggle.addEventListener("click", (e) => {
    e.stopPropagation();
    setOpen(menu.classList.contains("hidden"));
  });
  document.addEventListener("click", (e) => !area.contains(e.target) && setOpen(false));
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !menu.classList.contains("hidden")) {
      setOpen(false);
      toggle.focus();
    }
  });
  document.getElementById("signOutBtn").addEventListener("click", async () => {
    try {
      await fetch("/api/auth/logout", { method: "POST", credentials: "same-origin" });
    } catch (_) {}
    location.reload();
  });
  // Signed in on this page (e.g. back from Google): anything saved here as a guest moves across first.
  carryOver()
    .then((moved) => moved && notify(carriedText(moved)))
    .finally(() => memberCount().catch(() => showCount(0, 0)));
  // Own it / Want it on this page.
  onCollectionChange(() => memberCount().catch(() => {}));
}

if (area && count) {
  getJson("/api/me")
    .then((me) => (me.user ? signedIn(me.user) : signedOut()))
    // Accounts unavailable (e.g. no database): leave the account area empty, as the homepage does.
    .catch(() => guestCount());
}
