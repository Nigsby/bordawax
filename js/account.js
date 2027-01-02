/**
 * @fileoverview Accounts and user lists: API client, header sign-in panel
 * (Google / GitHub / Facebook, email + password), hash routes (#/my-lists,
 * #/my-lists/:id, #/u/:handle/:slug, #/admin[/:tab], #/account, #/verify/:token,
 * #/reset/:token, #/auth-error/:code), the list editor, album suggestions,
 * admin review, and the album-modal list picker.
 *
 * Everything here degrades gracefully: if /api is unavailable (e.g. a plain
 * static server), the account menu stays empty and the archive works as before.
 */

import { GENRE_STYLES, getGenreStyle, getInitials } from "./config.js";
import { ALL_CATALOG, CATALOG } from "./data.js";
import { getThumbUrl } from "./art.js";
import { escapeHtml, showToast } from "./ui.js";
import { findAppleAlbum } from "./apple-match.js";
import { COLLECTIONS, collectionItems, loadCollection, onCollectionChange, setCollection } from "./collection.js";
import { carriedText, carryOver, guestSummaryText } from "./guest.js";

const LOCAL_LIST_KEY = "bordawax_my_list";
const MAX_LIST_LENGTH = 100;

const account = {
  available: false,
  user: null,
  turnstileSiteKey: null,
  lists: null, // cached GET /api/lists result
  minLength: 25,
  onOpenAlbum: null,
  attention: null, // admins: { pendingSubmissions, reportedComments } from /api/admin/attention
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
export async function api(path, { method = "GET", body } = {}) {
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

/**
 * The account state the album modal needs.
 * @returns {{ available: boolean, user: { handle: string, name: string, avatarUrl: string | null, isAdmin: boolean } | null }}
 */
export function currentAccount() {
  return { available: account.available, user: account.user };
}

const sessionListeners = new Set();

/**
 * Calls back after the user signs in without a page reload.
 * @param {() => void} callback
 * @returns {void}
 */
export function onSessionChange(callback) {
  sessionListeners.add(callback);
}

// ---------------------------------------------------------------------------
// Shared rendering helpers
// ---------------------------------------------------------------------------

function albumThumb(album, size = "h-10 w-10") {
  const style = getGenreStyle(album?.genre);
  const url = album ? getThumbUrl(album) : "";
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

const PROVIDER_LABELS = { google: "Google", github: "GitHub", facebook: "Facebook", dev: "Dev login" };
// Sign-in providers offered to the public. Facebook is configured but hidden: Meta only lets the public use
// Facebook Login once the app is connected to a verified business portfolio. Add "facebook" here if that changes.
const PUBLIC_PROVIDERS = ["google", "github"];

/** Messages for refused OAuth sign-ins (#/auth-error/:code); codes come from src/auth.js. */
const AUTH_ERRORS = {
  "identity-taken": "That account is already connected to a different Bordawax account.",
  "email-exists": "An account with this email already exists. Sign in that way, then connect Facebook under Account.",
};

const inputClass =
  "w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-white placeholder-zinc-600 outline-none focus:border-zinc-500";
const primaryBtn = "rounded-xl bg-zinc-100 px-3.5 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-white disabled:opacity-50";

// Sign-in panel styles: a lifted surface, readable inputs, and one solid accent button (the email submit).
const authInput =
  "mt-1 w-full rounded-xl border border-white/20 bg-[#0f1013] px-3 py-2 text-sm text-white placeholder-zinc-500 outline-none transition focus:border-[#fa2d48]/70 focus:ring-2 focus:ring-[#fa2d48]/25";
const authLabel = "block text-[11px] font-semibold text-zinc-300";
const authSubmit =
  "w-full rounded-xl bg-[#d91c37] px-3.5 py-2.5 text-sm font-semibold text-white shadow-lg shadow-rose-950/40 transition hover:bg-[#c01831] disabled:opacity-50";
const oauthPill =
  "flex items-center justify-center gap-2.5 rounded-full border border-white/15 bg-white/[0.03] px-4 py-2 text-xs font-semibold text-zinc-100 transition hover:border-white/30 hover:bg-white/[0.07]";

const BRAND_ICONS = {
  google: `<svg class="h-4 w-4" viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.1H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 8 3l5.7-5.7C34 6.1 29.3 4 24 4 13 4 4 13 4 24s9 20 20 20 20-9 20-20c0-1.3-.1-2.6-.4-3.9z"/><path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 8 3l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.1H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.6-.4-3.9z"/></svg>`,
  github: `<svg class="h-4 w-4 text-zinc-100" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 .5a11.5 11.5 0 0 0-3.64 22.41c.58.1.79-.25.79-.56v-2c-3.2.7-3.88-1.37-3.88-1.37-.53-1.33-1.28-1.69-1.28-1.69-1.05-.71.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.76 2.7 1.25 3.36.96.1-.75.4-1.26.73-1.55-2.55-.29-5.24-1.28-5.24-5.68 0-1.25.45-2.28 1.18-3.08-.12-.29-.51-1.46.11-3.04 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.77 0c2.2-1.49 3.16-1.18 3.16-1.18.63 1.58.24 2.75.12 3.04.74.8 1.18 1.83 1.18 3.08 0 4.41-2.69 5.38-5.26 5.67.41.36.78 1.06.78 2.14v3.17c0 .31.21.67.8.56A11.5 11.5 0 0 0 12 .5z"/></svg>`,
  facebook: `<svg class="h-4 w-4" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="11" fill="#1877F2"/><path fill="#fff" d="M13.4 21v-6.8h2.3l.35-2.65H13.4V9.86c0-.77.21-1.29 1.32-1.29h1.41V6.2a19 19 0 0 0-2.06-.1c-2.04 0-3.43 1.24-3.43 3.53v1.95H8.33v2.65h2.31V21z"/></svg>`,
};

function signInButtons(redirect) {
  const q = `?redirect=${encodeURIComponent(redirect)}`;
  const local = ["localhost", "127.0.0.1"].includes(location.hostname);
  const pill = (provider, label) =>
    `<a href="/api/auth/${provider}/login${q}" class="${oauthPill}">${BRAND_ICONS[provider]}<span>Continue with ${label}</span></a>`;
  return `<div class="flex flex-col gap-2">
    ${PUBLIC_PROVIDERS.map((provider) => pill(provider, PROVIDER_LABELS[provider])).join("")}
    ${local ? `<a href="/api/auth/dev/login${q}&name=Dev%20User" class="${oauthPill} border-dashed text-zinc-400">Dev sign-in (localhost)</a>` : ""}
  </div>`;
}

/**
 * Provider buttons plus Sign in | Create account tabs, with "Forgot password?"
 * as a link under the password field. Rendered in the sign-in modal and on
 * sign-in-required pages; bind with bindSignInPanel (lookups are scoped, so
 * two panels can coexist).
 */
const RESEND_COOLDOWN_SECONDS = 60;

function signInPanel(redirect) {
  const tab =
    "flex-1 whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-semibold text-zinc-400 transition hover:text-white";
  const keep = guestSummaryText();
  return `<div data-signin>
    ${keep ? `<p class="mb-3 rounded-lg border border-emerald-400/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-100">Sign up or sign in and ${escapeHtml(keep)} will be saved to your account.</p>` : ""}
    ${signInButtons(redirect)}
    <div class="my-4 flex items-center gap-3 text-[11px] font-semibold uppercase tracking-wider text-[#9ca3af]"><span class="h-px flex-1 bg-white/10"></span>or use email<span class="h-px flex-1 bg-white/10"></span></div>
    <div data-tabs class="flex gap-1 rounded-xl border border-white/10 bg-[#0f1013] p-1" role="tablist">
      <button type="button" class="${tab}" data-tab="login" role="tab">Sign in</button>
      <button type="button" class="${tab}" data-tab="register" role="tab">Create account</button>
    </div>
    <form data-form="login" class="mt-3 space-y-3">
      <label class="${authLabel}">Email<input name="email" type="email" required autocomplete="email" placeholder="you@example.com" class="${authInput}" /></label>
      <div>
        <label class="${authLabel}">Password<input name="password" type="password" required autocomplete="current-password" class="${authInput}" /></label>
        <button type="button" data-tab="forgot" class="mt-1.5 text-[11px] font-semibold text-[#9ca3af] underline-offset-2 transition hover:text-white hover:underline">Forgot password?</button>
      </div>
      <button type="submit" class="${authSubmit}">Sign in</button>
    </form>
    <form data-form="register" class="mt-3 hidden space-y-3">
      <label class="${authLabel}">Display name<input name="name" type="text" maxlength="60" autocomplete="name" placeholder="How you'll appear on lists and comments" class="${authInput}" /></label>
      <label class="${authLabel}">Email<input name="email" type="email" required autocomplete="email" placeholder="you@example.com" class="${authInput}" /></label>
      <label class="${authLabel}">Password<input name="password" type="password" required minlength="10" maxlength="200" autocomplete="new-password" placeholder="At least 10 characters" class="${authInput}" /></label>
      <div data-turnstile></div>
      <button type="submit" class="${authSubmit}">Create account</button>
    </form>
    <form data-form="forgot" class="mt-3 hidden space-y-3">
      <p class="text-xs text-[#9ca3af]">We'll email you a link to set a new password. This also works if you usually sign in with Google or GitHub.</p>
      <label class="${authLabel}">Email<input name="email" type="email" required autocomplete="email" placeholder="you@example.com" class="${authInput}" /></label>
      <button type="submit" class="${authSubmit}">Email me a link</button>
      <button type="button" data-tab="login" class="text-[11px] font-semibold text-[#9ca3af] transition hover:text-white">&larr; Back to sign in</button>
    </form>
    <p data-message class="mt-2 hidden text-xs" role="status" aria-live="polite"></p>
    <div data-sent class="mt-2 hidden rounded-xl border border-zinc-800 bg-zinc-950/60 p-2.5 text-[11px] text-zinc-400">
      <p>Can't find it? Check your <strong class="text-zinc-200">Junk</strong> or <strong class="text-zinc-200">Spam</strong> folder for an email from <span class="text-zinc-200">noreply@bordawax.com</span>, and mark it as not junk.</p>
      <p class="mt-1">Sending another email cancels the link in the previous one, so always use the newest.</p>
      <button type="button" data-resend class="mt-2 rounded-lg border border-zinc-700 px-2.5 py-1 text-[11px] font-semibold text-zinc-200 transition hover:text-white disabled:cursor-not-allowed disabled:opacity-50">Resend email</button>
    </div>
  </div>`;
}

function setMessage(el, text, tone = "text-rose-300") {
  el.className = `mt-2 text-xs ${tone}`;
  el.textContent = text;
}

/** Re-reads /api/me after signing in, then re-renders the menu and the current route. */
async function refreshSession(nextHash) {
  const me = await api("/api/me");
  account.user = me.user;
  await carryGuestData();
  listsChanged();
  renderAccountArea();
  refreshAttention({ announce: true });
  sessionListeners.forEach((cb) => cb());
  if (nextHash && location.hash !== nextHash) location.hash = nextHash;
  else route();
}

function bindSignInPanel(root) {
  const el = root.querySelector("[data-signin]");
  if (!el) return;
  const message = el.querySelector("[data-message]");
  const sent = el.querySelector("[data-sent]");
  const resendBtn = el.querySelector("[data-resend]");
  let turnstileToken = null;
  let turnstileMounted = false;
  // The last email request (register or forgot), kept only in memory so "Resend email" can repeat it.
  let lastEmailRequest = null;
  let cooldownTimer = null;

  const startCooldown = (seconds = RESEND_COOLDOWN_SECONDS) => {
    clearInterval(cooldownTimer);
    let left = seconds;
    resendBtn.disabled = true;
    resendBtn.textContent = `Resend email (${left}s)`;
    cooldownTimer = setInterval(() => {
      left -= 1;
      if (left > 0) {
        resendBtn.textContent = `Resend email (${left}s)`;
        return;
      }
      clearInterval(cooldownTimer);
      resendBtn.disabled = false;
      resendBtn.textContent = "Resend email";
    }, 1000);
  };
  const showSent = (request) => {
    lastEmailRequest = request;
    sent.classList.remove("hidden");
    startCooldown();
    // Turnstile tokens are single-use: fetch a fresh one so a resend can pass the check.
    if (window.turnstile && request.path === "/api/auth/register") window.turnstile.reset();
  };
  resendBtn.addEventListener("click", async () => {
    if (!lastEmailRequest) return;
    resendBtn.disabled = true;
    try {
      const body = { ...lastEmailRequest.body };
      if (lastEmailRequest.path === "/api/auth/register") body.turnstileToken = turnstileToken;
      await api(lastEmailRequest.path, { method: "POST", body });
      setMessage(message, "Sent again. Use the link in the newest email.", "text-emerald-300");
      showSent(lastEmailRequest);
    } catch (err) {
      setMessage(message, err.message);
      startCooldown(err.status === 429 ? RESEND_COOLDOWN_SECONDS : 5);
    }
  });
  const select = (name) => {
    for (const b of el.querySelectorAll("[data-tabs] [data-tab]")) {
      const on = b.dataset.tab === name;
      b.classList.toggle("bg-white/10", on);
      b.classList.toggle("text-white", on);
      b.setAttribute("aria-selected", String(on));
    }
    for (const f of el.querySelectorAll("[data-form]")) f.classList.toggle("hidden", f.dataset.form !== name);
    message.classList.add("hidden");
    sent.classList.add("hidden");
    lastEmailRequest = null;
    clearInterval(cooldownTimer);
    if (name === "register" && !turnstileMounted) {
      turnstileMounted = true;
      mountTurnstile(el.querySelector("[data-turnstile]"), (token) => (turnstileToken = token));
    }
  };
  el.querySelectorAll("[data-tab]").forEach((b) => b.addEventListener("click", () => select(b.dataset.tab)));
  select("login");

  const submit = (name, handler) =>
    el.querySelector(`[data-form="${name}"]`).addEventListener("submit", async (e) => {
      e.preventDefault();
      const form = e.currentTarget;
      const button = form.querySelector("button[type=submit]");
      const values = Object.fromEntries(new FormData(form));
      button.disabled = true;
      try {
        await handler(values, form);
      } catch (err) {
        setMessage(message, err.message);
      } finally {
        button.disabled = false;
      }
    });

  submit("login", async ({ email, password }) => {
    await api("/api/auth/login", { method: "POST", body: { email, password } });
    closeSignInModal();
    await refreshSession();
  });
  submit("register", async ({ name, email, password }, form) => {
    const data = await api("/api/auth/register", { method: "POST", body: { name, email, password, turnstileToken } });
    form.reset();
    setMessage(message, `${data.message} Open the link on this device and enter your password to finish.`, "text-emerald-300");
    showSent({ path: "/api/auth/register", body: { name, email, password } });
  });
  submit("forgot", async ({ email }, form) => {
    const data = await api("/api/auth/password/forgot", { method: "POST", body: { email } });
    form.reset();
    setMessage(message, data.message, "text-emerald-300");
    showSent({ path: "/api/auth/password/forgot", body: { email } });
  });
}

/** A path on this site, or "/" (the same rule as safeRedirect in src/auth.js: no open redirects). */
function sitePath(target) {
  return typeof target === "string" && target.startsWith("/") && !target.startsWith("//") && !target.includes("\\") ? target : "/";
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

function requireSignInView(title, { redirect = currentPath(), text = "Sign in to create lists, choose the one that counts towards the Bordawax Community ranking, and suggest missing albums." } = {}) {
  showAccountView(
    panel(`<h2 class="text-lg font-extrabold text-white">${escapeHtml(title)}</h2>
      <p class="mt-1 text-sm text-zinc-400">${escapeHtml(text)}</p>
      <div class="mt-4 max-w-sm">${signInPanel(redirect)}</div>`)
  );
  bindSignInPanel(view.account);
}

/** Moves a guest's list, collection and today's quiz into the account just signed in to (js/guest.js). */
async function carryGuestData() {
  const moved = await carryOver();
  if (!moved) return;
  listsChanged();
  loadCollection(true);
  showToast(carriedText(moved));
}

/** Drops the cached lists after a change and refreshes the header's My Lists badge. */
function listsChanged() {
  account.lists = null;
  refreshListBadge();
}

let badgeTimer = null;

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

/**
 * Updates the header My Lists pill label: "12 Albums · 3 Lists" when signed in
 * (distinct albums across your lists), "4 Albums" for albums saved in this browser
 * when signed out, or a muted "0 Lists" when nothing is saved. Debounced; safe to call often.
 * @returns {void}
 */
onCollectionChange(() => refreshListBadge());

export function refreshListBadge() {
  clearTimeout(badgeTimer);
  badgeTimer = setTimeout(async () => {
    const label = document.getElementById("myListsCount");
    const link = document.getElementById("myListsBtn");
    if (!label || !link) return;
    let albums = 0;
    let lists = 0;
    try {
      if (account.user) {
        const [all] = await Promise.all([loadLists(), loadCollection()]);
        // Owned and Wish list count as lists once they hold an album.
        const collected = ["owned", "wanted"].map((kind) => collectionItems(kind).map((x) => x.album));
        lists = all.length + collected.filter((c) => c.length).length;
        albums = new Set([...all.flatMap((l) => l.items.filter((i) => i.album).map((i) => i.album)), ...collected.flat()]).size;
      } else {
        // My List and Own it / Want it, all kept in this browser.
        await loadCollection();
        albums = new Set([...readLocalList(), ...collectionItems("owned").map((x) => x.album), ...collectionItems("wanted").map((x) => x.album)]).size;
      }
    } catch (_) {
      albums = lists = 0;
    }
    const parts = [];
    if (albums) parts.push(plural(albums, "Album"));
    if (lists || !albums) parts.push(plural(lists, "List"));
    label.textContent = parts.join(" · ");
    label.classList.toggle("is-empty", !albums && !lists);
  }, 150);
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

const ATTENTION_SEEN = "bordawax_admin_attention_seen";

/** Total items waiting for an admin (0 for everyone else). */
function attentionTotal() {
  const a = account.attention;
  return a ? a.pendingSubmissions + a.reportedComments : 0;
}

/** Red count badge, or "" for 0. */
function countBadge(n, extra = "") {
  return n ? `<span class="inline-flex min-w-[1.1rem] items-center justify-center rounded-full bg-[#d91c37] px-1 text-[10px] font-bold leading-4 text-white ${extra}">${n > 99 ? "99+" : n}</span>` : "";
}

/**
 * Admins: fetches what's waiting (pending suggestions, reported comments), updates the
 * menu badge and tabs and, the first time the counts are seen this session, says so.
 * @param {{ announce?: boolean }} [opts]
 */
async function refreshAttention({ announce = false } = {}) {
  if (!account.user?.isAdmin) {
    account.attention = null;
    return;
  }
  try {
    account.attention = await api("/api/admin/attention");
  } catch (_) {
    return;
  }
  renderAccountArea();
  document.querySelectorAll("[data-admin-tab-count]").forEach((el) => {
    const n = el.dataset.adminTabCount === "submissions" ? account.attention.pendingSubmissions : account.attention.reportedComments;
    el.innerHTML = countBadge(n, "ml-1");
  });
  if (!announce || !attentionTotal()) return;
  // Once per browser session, and again if something new has come in since.
  const key = `${account.attention.pendingSubmissions}/${account.attention.reportedComments}`;
  try {
    if (sessionStorage.getItem(ATTENTION_SEEN) === key) return;
    sessionStorage.setItem(ATTENTION_SEEN, key);
  } catch (_) {}
  const { pendingSubmissions: p, reportedComments: c } = account.attention;
  showToast(
    [p ? `${p} album suggestion${p === 1 ? "" : "s"} awaiting approval` : "", c ? `${c} reported comment${c === 1 ? "" : "s"} to review` : ""]
      .filter(Boolean)
      .join(" · ") + ". Open Admin to deal with them."
  );
}

function renderAccountArea() {
  if (!account.available) {
    view.area.innerHTML = "";
    return;
  }
  const btn =
    "inline-flex items-center gap-2 whitespace-nowrap rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs font-semibold text-zinc-200 transition hover:border-zinc-600 hover:text-white";
  const menu =
    "absolute right-0 top-full z-50 mt-2 hidden w-60 rounded-xl border border-zinc-800 bg-[#121216] p-2 shadow-2xl";
  if (!account.user) {
    view.area.innerHTML = `<button id="signInOpenBtn" type="button" class="${btn}" aria-haspopup="dialog">Sign in</button>`;
    const open = document.getElementById("signInOpenBtn");
    open.addEventListener("click", () => openSignInModal({ trigger: open }));
    return;
  } else {
    const u = account.user;
    const avatar = u.avatarUrl
      ? `<img src="${escapeHtml(u.avatarUrl)}" alt="" class="h-5 w-5 rounded-full object-cover" referrerpolicy="no-referrer" />`
      : `<span class="flex h-5 w-5 items-center justify-center rounded-full bg-zinc-700 text-[10px] font-bold">${escapeHtml(u.name.slice(0, 1).toUpperCase())}</span>`;
    const item = "block rounded-lg px-2.5 py-2 text-xs font-semibold text-zinc-200 transition hover:bg-zinc-800 hover:text-white";
    const waiting = attentionTotal();
    view.area.innerHTML = `<button id="accountMenuBtn" type="button" class="${btn} relative" aria-haspopup="true" aria-expanded="false"${waiting ? ` aria-label="${escapeHtml(u.name)}: ${waiting} admin item${waiting === 1 ? "" : "s"} waiting"` : ""}>${avatar}<span class="hidden max-w-[10rem] truncate sm:inline">${escapeHtml(u.name)}</span>${countBadge(waiting, "absolute -right-1.5 -top-1.5")}</button>
      <div id="accountMenu" class="${menu}">
        <a href="#/my-lists" class="${item}">My Lists</a>
        <a href="#/account" class="${item}">Account</a>
        ${u.isAdmin ? `<a href="#/admin" class="${item} flex items-center justify-between">Admin ${countBadge(waiting)}</a>` : ""}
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

// ---------------------------------------------------------------------------
// Sign-in modal (centred over a dimmed, blurred backdrop)
// ---------------------------------------------------------------------------

let signInReturnFocus = null;

/** Closes the sign-in modal and returns focus to whatever opened it. */
export function closeSignInModal() {
  const modal = document.getElementById("signInModal");
  if (!modal) return;
  modal.remove();
  document.body.classList.remove("overflow-hidden");
  signInReturnFocus?.focus?.();
  signInReturnFocus = null;
}

/**
 * Opens the sign-in modal ("Sign in to Bordawax"). Used by the header button
 * and by "Sign in to comment" in the album modal.
 * @param {{ redirect?: string, trigger?: HTMLElement }} [options] trigger gets focus back on close
 * @returns {void}
 */
export function openSignInModal({ redirect, trigger } = {}) {
  closeSignInModal();
  // Buttons don't always take focus when clicked (Safari), so prefer the explicit trigger.
  signInReturnFocus = trigger || document.activeElement;
  const modal = document.createElement("div");
  modal.id = "signInModal";
  modal.className = "fixed inset-0 z-[60] flex items-start justify-center overflow-y-auto p-4 sm:items-center";
  modal.style.background = "rgba(0, 0, 0, 0.72)";
  modal.style.backdropFilter = "blur(4px)";
  modal.style.webkitBackdropFilter = "blur(4px)";
  modal.innerHTML = `<div role="dialog" aria-modal="true" aria-labelledby="signInTitle" class="relative my-8 w-full max-w-sm rounded-2xl border p-6 shadow-[0_24px_60px_-12px_rgba(0,0,0,0.85)]" style="background:#181a1f;border-color:rgba(255,255,255,0.14)">
      <button type="button" data-close aria-label="Close" class="absolute right-3 top-3 flex h-8 w-8 items-center justify-center rounded-full text-xl leading-none text-zinc-400 transition hover:bg-white/10 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-white/60">&times;</button>
      <h2 id="signInTitle" class="pr-8 text-lg font-extrabold tracking-tight text-white">Sign in to Bordawax</h2>
      <p class="mt-1 text-sm text-[#9ca3af]">Create your own lists and help shape the Community ranking.</p>
      <div class="mt-5">${signInPanel(redirect || currentPath())}</div>
    </div>`;
  document.body.appendChild(modal);
  document.body.classList.add("overflow-hidden");
  bindSignInPanel(modal);
  modal.querySelector("[data-close]").addEventListener("click", closeSignInModal);
  modal.addEventListener("mousedown", (e) => {
    if (e.target === modal) closeSignInModal();
  });
  modal.querySelector("[data-close]").focus();
}

// Escape closes the sign-in modal first (capture phase, so an album modal underneath stays open).
window.addEventListener(
  "keydown",
  (e) => {
    if (e.key !== "Escape" || !document.getElementById("signInModal")) return;
    e.stopImmediatePropagation();
    closeSignInModal();
  },
  true
);

// Keep keyboard focus inside the sign-in modal while it's open.
document.addEventListener("keydown", (e) => {
  const dialog = document.querySelector("#signInModal [role=dialog]");
  if (e.key !== "Tab" || !dialog) return;
  const focusable = [...dialog.querySelectorAll("a[href], button:not([disabled]), input:not([type=hidden]), [tabindex]:not([tabindex='-1'])")].filter(
    (n) => n.offsetParent !== null
  );
  if (!focusable.length) return;
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (e.shiftKey && document.activeElement === first) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault();
    first.focus();
  }
});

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

/** #/my-lists/owned and #/my-lists/wanted: the albums in one collection, newest first. */
/** A "Filter this list" box for the rows of the [data-filter-list] list that follows it. */
function listFilterInput(label) {
  return `<input type="search" data-list-filter autocomplete="off" placeholder="${escapeHtml(label)} by title, artist or year&hellip;" aria-label="${escapeHtml(label)}" class="mb-2 w-full rounded-xl border border-zinc-800 bg-[#09090b] px-3 py-2 text-sm text-zinc-100 placeholder-zinc-500 outline-none focus:border-zinc-600" />`;
}

/** Shows only the rows whose data-filter-text contains every word typed in the filter box. */
function applyListFilter(root) {
  const input = root.querySelector("[data-list-filter]");
  const list = root.querySelector("[data-filter-list]");
  if (!input || !list) return;
  const words = input.value.toLowerCase().split(/\s+/).filter(Boolean);
  let shown = 0;
  list.querySelectorAll(":scope > li[data-filter-text]").forEach((li) => {
    const match = words.every((w) => li.dataset.filterText.includes(w));
    li.hidden = !match;
    if (match) shown++;
  });
  let none = list.querySelector(":scope > [data-filter-none]");
  if (words.length && !shown) {
    if (!none) {
      none = document.createElement("li");
      none.dataset.filterNone = "";
      none.className = "px-2 py-4 text-center text-sm text-zinc-500";
      none.textContent = "No albums in this list match.";
      list.append(none);
    }
  } else none?.remove();
}

function bindListFilter(root) {
  root.querySelector("[data-list-filter]")?.addEventListener("input", () => applyListFilter(root));
}

async function renderCollection(kind) {
  const c = COLLECTIONS[kind];
  if (!account.user) return requireSignInView(c.title);
  showAccountView(panel(`<p class="text-sm text-zinc-400">Loading ${escapeHtml(c.title)}&hellip;</p>`));
  await loadCollection(true);
  const items = collectionItems(kind).filter((x) => CATALOG.has(x.album));
  const other = kind === "owned" ? "wanted" : "owned";
  const rows = items
    .map(({ album: slug }) => {
      const a = CATALOG.get(slug);
      return `<li data-slug="${escapeHtml(slug)}" data-filter-text="${escapeHtml(`${a.title} ${a.artist} ${a.year || ""}`.toLowerCase())}" class="flex items-center gap-3 rounded-lg px-2 py-1.5 hover:bg-zinc-800/40">
        ${albumThumb(a)}
        <a href="/album/${encodeURIComponent(slug)}" class="min-w-0 flex-1 hover:underline">
          <span class="block truncate text-sm font-semibold text-white">${escapeHtml(a.title)}</span>
          <span class="block truncate text-[11px] text-zinc-400">${escapeHtml(a.artist)}${a.year ? ` &middot; ${a.year}` : ""}</span>
        </a>
        ${kind === "wanted" ? `<button type="button" data-move class="shrink-0 rounded-lg border border-zinc-700 px-2.5 py-1.5 text-[11px] font-semibold text-zinc-300 transition hover:border-emerald-400/60 hover:text-white">Got it</button>` : ""}
        <button type="button" data-remove aria-label="Remove ${escapeHtml(a.title)} from ${escapeHtml(c.title)}" class="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-sm text-zinc-400 transition hover:bg-zinc-800 hover:text-rose-300">&times;</button>
      </li>`;
    })
    .join("");
  showAccountView(`
    <div class="mb-4 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 class="text-xl font-black text-white"><span aria-hidden="true">${c.icon}</span> ${escapeHtml(c.title)}</h1>
        <p class="mt-1 text-sm text-zinc-400">${items.length} album${items.length === 1 ? "" : "s"}. Only you can see this.</p>
      </div>
      <a href="#/my-lists" class="text-xs font-semibold text-zinc-400 hover:text-white">&larr; My Lists</a>
    </div>
    ${panel(
      items.length
        ? `${items.length > 5 ? listFilterInput(`Filter ${c.title}`) : ""}<ul data-filter-list class="space-y-0.5">${rows}</ul>`
        : `<p class="text-sm text-zinc-400">${escapeHtml(c.empty)}</p>`
    )}`);
  bindListFilter(view.account);
  view.account.querySelectorAll("li[data-slug]").forEach((li) => {
    const slug = li.dataset.slug;
    const act = async (next, message) => {
      li.querySelectorAll("button").forEach((b) => (b.disabled = true));
      try {
        await setCollection(slug, next);
        li.remove();
        showToast(message);
      } catch (err) {
        showToast(err.message);
        li.querySelectorAll("button").forEach((b) => (b.disabled = false));
      }
    };
    const title = CATALOG.get(slug).title;
    li.querySelector("[data-remove]").addEventListener("click", () => act(null, `${title} removed from ${c.title}`));
    li.querySelector("[data-move]")?.addEventListener("click", () => act(other, `${title} moved to ${COLLECTIONS[other].title}`));
  });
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

  await loadCollection(true);
  const collectionCards = Object.entries(COLLECTIONS)
    .map(([kind, c]) => {
      const n = collectionItems(kind).length;
      return `<a href="#/my-lists/${kind}" class="flex items-center gap-3 rounded-2xl border border-zinc-800/80 bg-[#121216] p-4 transition hover:border-zinc-600">
        <span aria-hidden="true" class="flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${kind === "owned" ? "bg-emerald-500/15 text-emerald-200" : "bg-rose-500/15 text-rose-200"} text-base">${c.icon}</span>
        <span class="min-w-0"><span class="block text-sm font-bold text-white">${c.title}</span><span class="block text-[11px] text-zinc-400">${n} album${n === 1 ? "" : "s"} &middot; private</span></span>
      </a>`;
    })
    .join("");

  showAccountView(`${importBanner}
    <div class="mb-4 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h2 class="text-xl font-black text-white">My Lists</h2>
        <p class="mt-1 text-sm text-zinc-400">One list can count towards the Community ranking. It needs at least ${account.minLength} albums; shorter lists carry less weight than full 100-album lists.</p>
      </div>
      <a href="#/" class="text-xs font-semibold text-zinc-400 hover:text-white">&larr; Back to the archive</a>
    </div>
    <h3 class="mb-2 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">Your collection</h3>
    <div class="mb-5 grid grid-cols-1 gap-3 sm:grid-cols-2">${collectionCards}</div>
    <h3 class="mb-2 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">Ranked lists</h3>
    <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">${cards}</div>
    ${panel(
      `<form id="newListForm" class="flex flex-col gap-2 sm:flex-row">
        <input id="newListTitle" maxlength="80" required placeholder="New list title, e.g. Desert Island Discs" class="flex-1 rounded-xl border border-zinc-800 bg-[#09090b] px-3 py-2 text-sm text-zinc-100 placeholder-zinc-500 outline-none focus:border-zinc-600" />
        <button class="rounded-xl bg-[#d91c37] px-4 py-2 text-sm font-semibold text-white transition hover:bg-[#c01831]">Create list</button>
      </form>`,
      "mt-4"
    )}`);

  document.getElementById("newListForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const title = document.getElementById("newListTitle").value.trim();
    if (!title) return;
    try {
      const { list } = await api("/api/lists", { method: "POST", body: { title } });
      listsChanged();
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
      listsChanged();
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
    listsChanged();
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
    listsChanged();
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
      listsChanged();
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
    ol.innerHTML = `<li class="px-2 py-6 text-center text-sm text-zinc-500">No albums yet. Search the catalogue above to add some.</li>`;
    return;
  }
  const iconBtn =
    // 32 px square: big enough to tap reliably (WCAG asks for at least 24 px).
    "inline-flex h-8 w-8 items-center justify-center rounded-md text-sm text-zinc-400 transition hover:bg-zinc-800 hover:text-white disabled:opacity-30";
  ol.innerHTML = items
    .map((item, idx) => {
      const { title, artist, album, status } = itemLabel(item);
      return `<li data-idx="${idx}" data-filter-text="${escapeHtml(`${title} ${artist} ${album?.year || ""}`.toLowerCase())}" class="editor-item flex items-center gap-3 rounded-lg px-2 py-1.5 hover:bg-zinc-800/40">
        <button type="button" data-drag-handle class="drag-handle inline-flex h-8 w-8 shrink-0 cursor-grab touch-none items-center justify-center rounded-md text-zinc-500 transition hover:bg-zinc-800 hover:text-white active:cursor-grabbing" aria-label="Drag to reorder ${escapeHtml(title)} (or use the arrow keys)" title="Drag to reorder">
          <svg viewBox="0 0 10 16" width="10" height="16" fill="currentColor" aria-hidden="true"><circle cx="2" cy="2" r="1.5"/><circle cx="8" cy="2" r="1.5"/><circle cx="2" cy="8" r="1.5"/><circle cx="8" cy="8" r="1.5"/><circle cx="2" cy="14" r="1.5"/><circle cx="8" cy="14" r="1.5"/></svg>
        </button>
        <span data-position class="w-7 shrink-0 text-right font-mono text-xs text-zinc-500">${idx + 1}</span>
        ${albumThumb(album, "h-9 w-9")}
        <div class="min-w-0 flex-1">
          <div class="truncate text-sm font-semibold text-white">${
            item.album && album ? `<a href="/album/${encodeURIComponent(item.album)}" class="hover:underline">${escapeHtml(title)}</a>` : escapeHtml(title)
          }</div>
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
  applyListFilter(ol.parentElement);
}

/**
 * Drag-to-reorder for the list editor with pointer events, so it works with a mouse,
 * a finger or a pen (the HTML drag-and-drop API does nothing on touch screens). The
 * row follows the pointer through the list, the numbers update as it goes, and the
 * page scrolls when the pointer nears the top or bottom edge. Arrow keys on the
 * handle move one place.
 * @param {HTMLOListElement} ol
 */
function enableDragReorder(ol) {
  let drag = null;
  const EDGE = 60; // px from the viewport edge where auto-scroll starts

  const renumber = () => ol.querySelectorAll(".editor-item [data-position]").forEach((el, i) => (el.textContent = String(i + 1)));

  // Moves the dragged row to wherever the pointer is among the other rows.
  const place = (y) => {
    const rows = [...ol.querySelectorAll(".editor-item")].filter((r) => r !== drag.li);
    const before = rows.find((r) => {
      const box = r.getBoundingClientRect();
      return y < box.top + box.height / 2;
    });
    if (before) {
      if (before !== drag.li.nextElementSibling) ol.insertBefore(drag.li, before);
    } else if (drag.li !== ol.lastElementChild) {
      ol.appendChild(drag.li);
    }
    renumber();
  };

  const scrollStep = () => {
    if (!drag) return;
    const y = drag.y;
    const speed = y < EDGE ? -(EDGE - y) / 3 : y > innerHeight - EDGE ? (y - (innerHeight - EDGE)) / 3 : 0;
    if (speed) {
      window.scrollBy(0, speed);
      place(y);
    }
    drag.raf = requestAnimationFrame(scrollStep);
  };

  const finish = (commit) => {
    if (!drag) return;
    cancelAnimationFrame(drag.raf);
    const { li, from } = drag;
    const to = [...ol.querySelectorAll(".editor-item")].indexOf(li);
    li.classList.remove("dragging", "bg-zinc-800", "ring-1", "ring-[#fa2d48]/60", "shadow-lg");
    document.body.classList.remove("select-none");
    drag = null;
    if (commit && to !== -1 && to !== from) moveItem(from, to);
    else renderEditorItems(); // put the rows back exactly as the data has them
  };

  ol.addEventListener("pointerdown", (e) => {
    if (e.target.closest("[data-drag-handle]") && document.querySelector("#editorItems")?.parentElement?.querySelector("[data-list-filter]")?.value) {
      clearEditorFilter();
      renderEditorItems();
      return;
    }
    const handle = e.target.closest("[data-drag-handle]");
    if (!handle || e.button > 0 || drag) return;
    const li = handle.closest(".editor-item");
    e.preventDefault();
    // Capture on the list, not the handle: moving the row detaches the handle for a moment,
    // and an element that leaves the document loses pointer capture (ending the drag).
    ol.setPointerCapture(e.pointerId);
    drag = { li, handle, from: Number(li.dataset.idx), y: e.clientY, pointerId: e.pointerId, raf: 0 };
    li.classList.add("dragging", "bg-zinc-800", "ring-1", "ring-[#fa2d48]/60", "shadow-lg");
    document.body.classList.add("select-none");
    drag.raf = requestAnimationFrame(scrollStep);
  });
  ol.addEventListener("pointermove", (e) => {
    if (!drag || e.pointerId !== drag.pointerId) return;
    drag.y = e.clientY;
    place(e.clientY);
  });
  ol.addEventListener("pointerup", (e) => drag && e.pointerId === drag.pointerId && finish(true));
  ol.addEventListener("pointercancel", () => finish(false));
  ol.addEventListener("lostpointercapture", (e) => e.target === ol && finish(true));
  ol.addEventListener("keydown", (e) => {
    const handle = e.target.closest("[data-drag-handle]");
    if (!handle || drag) return;
    if (e.key === "Escape") return;
    const idx = Number(handle.closest(".editor-item").dataset.idx);
    const to = { ArrowUp: idx - 1, ArrowDown: idx + 1, Home: 0, End: editor.list.items.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    moveItem(idx, to);
    ol.querySelectorAll("[data-drag-handle]")[Math.max(0, Math.min(to, editor.list.items.length - 1))]?.focus();
  });
  // Escape while dragging puts the row back.
  document.addEventListener("keydown", (e) => {
    if (drag && e.key === "Escape") finish(false);
  });
}

/** Empties the editor's filter box (reordering only makes sense with every album showing). */
function clearEditorFilter() {
  const input = document.querySelector("#editorItems")?.parentElement?.querySelector("[data-list-filter]");
  if (input?.value) input.value = "";
}

function moveItem(from, to) {
  clearEditorFilter();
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
function mountTurnstile(container, onToken = (token) => (editor.turnstileToken = token)) {
  if (!account.turnstileSiteKey || !container) return;
  const render = () =>
    window.turnstile.render(container, {
      sitekey: account.turnstileSiteKey,
      theme: "dark",
      callback: (token) => onToken(token),
      "expired-callback": () => onToken(null),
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
    <h1 class="sr-only">Edit list: ${escapeHtml(list.title)}</h1>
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
    <!-- Adding albums comes first, so a long list never pushes it off screen; it's the
         editor's main action, so it stands out from the plain panels around it. -->
    <section aria-labelledby="addAlbumsHeading" class="mt-3 rounded-2xl border border-[#fa2d48]/40 bg-[#1b1b22] p-4 shadow-lg shadow-black/40 ring-1 ring-white/5 sm:p-5">
      <h2 id="addAlbumsHeading" class="flex items-center gap-2 text-sm font-bold text-white">
        <svg class="h-4 w-4 text-[#fc5a6e]" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"></path></svg>
        Add albums
      </h2>
      <input id="albumSearch" type="search" autocomplete="off" placeholder="Search the catalogue by title, artist or year&hellip;" aria-labelledby="addAlbumsHeading" class="${input} mt-3 w-full py-3 text-sm" />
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
    </section>
    ${panel(`
      <div class="mb-2 flex items-center justify-between">
        <h2 class="text-sm font-bold text-white">Your ranking</h2>
        <span class="text-[11px] text-zinc-500">Drag to reorder, or use the arrows</span>
      </div>
      ${listFilterInput("Filter this list")}
      <ol id="editorItems" data-filter-list class="space-y-0.5"></ol>
    `, "mt-3")}
`);

  renderEditorMeta();
  renderEditorItems();
  bindListFilter(document.getElementById("editorItems").parentElement);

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
      listsChanged();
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
  enableDragReorder(ol);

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
    const submit = form.querySelector('[type="submit"]');
    if (submit?.disabled) return; // a send is already in flight (double click / double Enter)
    if (editor.list.items.length >= MAX_LIST_LENGTH) return showToast(`Lists hold up to ${MAX_LIST_LENGTH} albums`);
    const body = {
      title: form.title.value,
      artist: form.artist.value,
      year: form.year.value,
      notes: form.notes.value,
      turnstileToken: editor.turnstileToken,
    };
    if (submit) submit.disabled = true;
    try {
      const { submission, existing } = await api("/api/submissions", { method: "POST", body });
      const listed = editor.list.items.some((it) => (it.submission?.id || it.submission) === submission.id);
      if (!listed) editor.list.items.push({ submission });
      form.reset();
      editor.turnstileToken = null;
      if (window.turnstile) window.turnstile.reset();
      renderEditorItems();
      renderEditorMeta();
      if (!listed) scheduleSave();
      showToast(
        listed
          ? "That suggestion is already on this list"
          : existing
            ? "Someone has already suggested that album: it's on your list and awaiting review"
            : "Thanks! Your suggestion is awaiting review"
      );
    } catch (err) {
      showToast(err.message);
    } finally {
      if (submit) submit.disabled = false;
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
// Admin area: #/admin/submissions | imports | albums[/q/:query | /:slug] | comments[/reported] | users[/:query]
// ---------------------------------------------------------------------------

const ADMIN_TABS = [
  ["submissions", "Submissions"],
  ["imports", "Imports"],
  ["albums", "Albums"],
  ["comments", "Comments"],
  ["users", "Users"],
];

/** Shows an admin page with the tab bar above it. */
function showAdminView(active, html) {
  const tabCount = (key) => {
    if (key !== "submissions" && key !== "comments") return "";
    const a = account.attention;
    const n = a ? (key === "submissions" ? a.pendingSubmissions : a.reportedComments) : 0;
    return `<span data-admin-tab-count="${key}">${countBadge(n, "ml-1")}</span>`;
  };
  const tabs = ADMIN_TABS.map(
    ([key, label]) =>
      `<a href="#/admin/${key === "comments" && account.attention?.reportedComments ? "comments/reported" : key}" data-admin-tab="${key}" class="inline-flex items-center rounded-lg px-3 py-1.5 text-xs font-semibold transition ${key === active ? "bg-zinc-800 text-white" : "text-zinc-400 hover:text-white"}">${label}${tabCount(key)}</a>`
  ).join("");
  showAccountView(`
    <div class="mb-4 flex flex-wrap items-center justify-between gap-3">
      <h2 class="text-xl font-black text-white">Admin</h2>
      <nav class="inline-flex rounded-xl border border-zinc-800 bg-[#09090b] p-1" aria-label="Admin sections">${tabs}</nav>
    </div>
    ${html}`);
}

/**
 * Routes #/admin/:tab/:arg to the right admin page.
 * @param {string} [tab]
 * @param {string} [arg] comments filter, users search query, or album slug ("q" for an album search)
 * @param {string} [arg2] album search query
 * @returns {Promise<void> | void}
 */
function renderAdmin(tab = "submissions", arg = "", arg2 = "") {
  if (!account.user) return requireSignInView("Admin");
  if (!account.user.isAdmin) return showAccountView(panel(`<p class="text-sm text-zinc-400">Only the site admin can see this page.</p>`));
  refreshAttention();
  if (tab === "imports") return renderAdminImports();
  if (tab === "albums") return arg === "q" ? renderAdminAlbums(arg2 || "") : arg ? renderAdminAlbumEditor(arg) : renderAdminAlbums();
  if (tab === "comments") return renderAdminComments(arg === "reported" ? "reported" : "recent");
  if (tab === "users") return renderAdminUsers(arg);
  return renderAdminSubmissions();
}

/**
 * Swaps an Edit button's target for a small title / artist / year form, so an admin can
 * fix a typo in a suggestion before importing (or retrying) it.
 * @param {HTMLElement} target element to replace while editing
 * @param {{ id: string, title: string, artist: string, year?: number | null }} s
 * @param {(r: object, restore: () => void) => void} onSaved after a successful save, with the
 *   API response and a function that puts the original element back (update it first)
 */
function editSubmissionDetails(target, s, onSaved) {
  const input =
    "rounded-lg border border-zinc-800 bg-[#09090b] px-2.5 py-1.5 text-xs text-zinc-100 placeholder-zinc-500 outline-none focus:border-zinc-600";
  const form = document.createElement("form");
  form.className = "flex flex-wrap items-center gap-2";
  form.innerHTML = `
    <input name="title" required maxlength="150" value="${escapeHtml(s.title)}" aria-label="Title" class="${input} min-w-0 flex-1" />
    <input name="artist" required maxlength="150" value="${escapeHtml(s.artist)}" aria-label="Artist" class="${input} min-w-0 flex-1" />
    <input name="year" inputmode="numeric" maxlength="4" value="${escapeHtml(s.year ?? "")}" placeholder="Year" aria-label="Year" class="${input} w-16" />
    <button type="button" data-cancel class="rounded-lg border border-zinc-700 px-3 py-1.5 text-xs font-semibold text-zinc-300 hover:text-white">Cancel</button>
    <button class="rounded-lg bg-emerald-500/90 px-3 py-1.5 text-xs font-semibold text-black hover:bg-emerald-400">Save</button>
    <p data-edit-error role="alert" class="hidden w-full text-xs text-rose-300"></p>`;
  target.replaceWith(form);
  const errorEl = form.querySelector("[data-edit-error]");
  form.title.focus();
  form.querySelector("[data-cancel]").addEventListener("click", () => form.replaceWith(target));
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const r = await api(`/api/admin/submissions/${encodeURIComponent(s.id)}`, {
        method: "PATCH",
        body: { title: form.title.value, artist: form.artist.value, year: form.year.value },
      });
      showToast(r.linked ? `Already in the catalogue: linked to ${r.submission.albumSlug}` : "Details updated");
      Object.assign(s, { title: r.submission.title, artist: r.submission.artist, year: r.submission.year });
      onSaved(r, () => form.replaceWith(target));
    } catch (err) {
      // Shown in the form: a toast is easy to miss, and the form would look unchanged.
      errorEl.textContent = err.message;
      errorEl.classList.remove("hidden");
    }
  });
}

/**
 * Looks the album up on Apple from this browser, for the import to use: Apple answers 403
 * to Cloudflare's servers, so the Worker can't. Returns { appleId, artworkUrl, source },
 * null for no match, or { error } (the import then falls back to the Wikipedia cover).
 */
async function appleMatch({ title, artist, year }) {
  const getJson = async (url) => {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  };
  try {
    return await findAppleAlbum(title, artist, year || null, { getJson, wait: (ms) => new Promise((r) => setTimeout(r, ms / 6)) });
  } catch (err) {
    return { error: err?.message || String(err) };
  }
}

async function renderAdminSubmissions(status = "pending") {
  showAdminView("submissions", panel(`<p class="text-sm text-zinc-400">Loading submissions&hellip;</p>`));
  let data;
  try {
    data = await api(`/api/admin/submissions?status=${encodeURIComponent(status)}`);
  } catch (err) {
    return showAdminView("submissions", panel(`<p class="text-sm text-rose-300">${escapeHtml(err.message)}</p>`));
  }
  const genres = data.genres || Object.keys(GENRE_STYLES);
  const input =
    "rounded-lg border border-zinc-800 bg-[#09090b] px-2.5 py-1.5 text-xs text-zinc-100 placeholder-zinc-500 outline-none focus:border-zinc-600";
  const tab = (s, label) =>
    `<button type="button" data-status="${s}" class="rounded-lg px-3 py-1.5 text-xs font-semibold transition ${s === status ? "bg-zinc-800 text-white" : "text-zinc-400 hover:text-white"}">${label}</button>`;
  // Same as slugify() in src/http.js.
  const LIGATURES = { æ: "ae", ø: "o", ß: "ss", œ: "oe", ð: "d", þ: "th", ł: "l", đ: "d" };
  const slugGuess = (s) =>
    `${s.title} ${s.artist}`
      .toLowerCase()
      .replace(/[æøßœðþłđ]/g, (c) => LIGATURES[c])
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
            <span class="flex items-center gap-2 text-[11px] text-zinc-500">by @${escapeHtml(s.submitted_by_handle)} &middot; on ${s.list_count} list${s.list_count === 1 ? "" : "s"}${
              status === "pending" || status === "approved"
                ? ` <button type="button" data-edit-details class="rounded-md border border-zinc-700 px-2 py-0.5 font-semibold text-zinc-300 hover:text-white">Edit</button>`
                : ""
            }</span>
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
                  <p data-approve-error role="alert" class="hidden text-xs text-rose-300 sm:col-span-2"></p>
                </form>`
              : `<p class="mt-2 text-[11px] text-zinc-500">${
                  s.album_slug ? `Slug <code class="text-zinc-300">${escapeHtml(s.album_slug)}</code> &middot; ${escapeHtml(s.genre || "")} &middot; ${escapeHtml(s.label || "")}` : ""
                }${s.reject_reason ? `Reason: ${escapeHtml(s.reject_reason)}` : ""}</p>`
          }
        </article>`
        )
        .join("")
    : `<p class="text-sm text-zinc-400">Nothing ${escapeHtml(status)}.</p>`;

  showAdminView("submissions", `
    <div class="mb-4 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h3 class="text-base font-bold text-white">Review submissions</h3>
        <p class="mt-1 text-sm text-zinc-400">Approving an album starts its import (cover, tracks and credits, checked and published); follow it under <a href="#/admin/imports" class="text-zinc-200 underline hover:text-white">Imports</a>.</p>
      </div>
      <div class="flex flex-wrap gap-2">
      ${
        status === "pending" && data.submissions.length > 1
          ? `<button id="approveAllBtn" type="button" class="rounded-xl bg-emerald-500/90 px-3 py-2 text-xs font-semibold text-black hover:bg-emerald-400">Approve all ready</button>`
          : ""
      }
      <button id="rebuildCommunityBtn" type="button" class="rounded-xl border border-fuchsia-500/40 bg-fuchsia-500/10 px-3 py-2 text-xs font-semibold text-fuchsia-200 hover:bg-fuchsia-500/20">Rebuild Community now</button>
      </div>
    </div>
    <div class="mb-3 inline-flex rounded-xl border border-zinc-800 bg-[#09090b] p-1">
      ${tab("pending", "Pending")}${tab("approved", "Approved")}${tab("rejected", "Rejected")}${tab("imported", "Imported")}
    </div>
    <div id="submissionCards" class="space-y-3">${cards}</div>`);

  view.account.querySelectorAll("[data-status]").forEach((btn) =>
    btn.addEventListener("click", () => renderAdminSubmissions(btn.dataset.status))
  );
  document.getElementById("rebuildCommunityBtn").addEventListener("click", async () => {
    try {
      const r = await api("/api/admin/community/rebuild", { method: "POST" });
      showToast(r.published ? `Community rebuilt from ${r.ballotCount} lists` : `Only ${r.ballotCount} eligible lists so far, not published yet`);
    } catch (err) {
      showToast(err.message);
    }
  });
  // Approving, rejecting or editing one card leaves the others (and anything typed into
  // them) alone, rather than reloading the list.
  const cardsEl = document.getElementById("submissionCards");
  const removeCard = (article) => {
    article.remove();
    if (!cardsEl.querySelector("article")) cardsEl.innerHTML = `<p class="text-sm text-zinc-400">Nothing ${escapeHtml(status)}.</p>`;
    if (cardsEl.querySelectorAll("article").length < 2) document.getElementById("approveAllBtn")?.remove();
  };
  const heading = (s) =>
    `${escapeHtml(s.title)} <span class="font-normal text-zinc-400">&middot; ${escapeHtml(s.artist)}${s.year ? ` &middot; ${escapeHtml(s.year)}` : ""}</span>`;

  view.account.querySelectorAll("[data-edit-details]").forEach((btn) => {
    const article = btn.closest("article");
    const s = data.submissions.find((x) => x.id === article.dataset.id);
    btn.addEventListener("click", () => {
      const h3 = article.querySelector("h3");
      const oldGuess = slugGuess(s);
      editSubmissionDetails(h3, s, (r, restore) => {
        if (r.linked) return removeCard(article);
        h3.innerHTML = heading(s);
        restore();
        // Keep the slug in step with the corrected name unless it was typed by hand.
        const slugInput = article.querySelector(".approve-form")?.albumSlug;
        if (slugInput && slugInput.value === oldGuess) slugInput.value = slugGuess(s);
      });
    });
  });

  /** Approves one card; returns true on success, otherwise shows the error in the card. */
  const approve = async (form) => {
    // Already being approved (a double click, or Approve during Approve all): don't send twice.
    if (form.dataset.busy) return null;
    form.dataset.busy = "1";
    form.querySelectorAll("button").forEach((b) => (b.disabled = true));
    const article = form.closest("article");
    const errorEl = form.querySelector("[data-approve-error]");
    errorEl.classList.add("hidden");
    try {
      const sub = data.submissions.find((x) => x.id === article.dataset.id);
      const apple = sub ? await appleMatch(sub) : undefined;
      const r = await api(`/api/admin/submissions/${encodeURIComponent(article.dataset.id)}/approve`, {
        method: "POST",
        body: { albumSlug: form.albumSlug.value, genre: form.genre.value, label: form.label.value, note: form.note.value, apple },
      });
      removeCard(article);
      refreshAttention();
      return r;
    } catch (err) {
      errorEl.textContent = err.message;
      errorEl.classList.remove("hidden");
      delete form.dataset.busy;
      form.querySelectorAll("button").forEach((b) => (b.disabled = false));
      return null;
    }
  };
  const ready = (form) => form.genre.value && form.label.value.trim() && form.note.value.trim() && form.albumSlug.value.trim();

  view.account.querySelectorAll(".approve-form").forEach((form) => {
    const article = form.closest("article");
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const r = await approve(form);
      if (r) showToast(r.job ? `Approved as ${r.albumSlug}, import queued` : `Approved as ${r.albumSlug}`);
    });
    form.querySelector(".reject-btn").addEventListener("click", async () => {
      const reason = prompt("Reason for rejecting (shown to the submitter):", "");
      if (reason === null) return;
      try {
        await api(`/api/admin/submissions/${encodeURIComponent(article.dataset.id)}/reject`, { method: "POST", body: { reason } });
        showToast("Rejected");
        removeCard(article);
        refreshAttention();
      } catch (err) {
        showToast(err.message);
      }
    });
  });

  document.getElementById("approveAllBtn")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    const forms = [...cardsEl.querySelectorAll(".approve-form")].filter((f) => ready(f) && !f.dataset.busy);
    const skipped = cardsEl.querySelectorAll(".approve-form").length - forms.length;
    if (!forms.length) return showToast("Fill in genre, label and note on at least one album first");
    btn.disabled = true;
    btn.textContent = `Approving ${forms.length}…`;
    let approved = 0;
    // One at a time: each approval queues its own import, and errors stay on their card.
    for (const form of forms) if (await approve(form)) approved++;
    const failed = forms.length - approved;
    showToast(
      [`Approved ${approved}, imports queued`, failed ? `${failed} failed (see the cards)` : "", skipped ? `${skipped} not filled in` : ""]
        .filter(Boolean)
        .join(" · ")
    );
    if (btn.isConnected) {
      btn.disabled = false;
      btn.textContent = "Approve all ready";
    }
  });
}

// --- Imports: approved submissions, imported by the queue consumer (src/imports.js) ---

const IMPORT_POLL_MS = 3000;
let importPollTimer = null;

const IMPORT_STATES = {
  waiting: ["Waiting", "border-zinc-600/60 bg-zinc-500/10 text-zinc-300"],
  queued: ["Queued", "border-sky-500/40 bg-sky-500/10 text-sky-200"],
  running: ["Importing", "border-amber-500/40 bg-amber-500/10 text-amber-200"],
  done: ["Imported", "border-emerald-500/40 bg-emerald-500/10 text-emerald-200"],
  failed: ["Failed", "border-rose-500/40 bg-rose-500/10 text-rose-200"],
};

function importState(s) {
  if (s.status === "imported") return "done";
  return s.job?.status || "waiting";
}

function importChip(state) {
  const [label, cls] = IMPORT_STATES[state] || IMPORT_STATES.waiting;
  return `<span class="inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-bold ${cls}">${
    state === "queued" || state === "running" ? `<span class="h-1.5 w-1.5 animate-pulse rounded-full bg-current"></span>` : ""
  }${label}</span>`;
}

function importRow(s) {
  const state = importState(s);
  const warnings = s.job?.warnings || [];
  const action =
    state === "done"
      ? `${warnings.length ? `<a href="#/admin/albums/${encodeURIComponent(s.albumSlug)}" class="${smallBtn} inline-block">Edit album</a>` : ""}<a href="/album/${encodeURIComponent(s.albumSlug)}" class="${smallBtn} inline-block">View album</a>`
      : state === "waiting" || state === "failed"
        ? `<button type="button" data-import="${escapeHtml(s.id)}" class="rounded-lg bg-emerald-500/90 px-3 py-1.5 text-xs font-semibold text-black hover:bg-emerald-400">${state === "failed" ? "Retry" : "Import"}</button>`
        : "";
  return `<tr class="border-b border-zinc-800/70 align-top last:border-0">
      <td class="py-2.5 pr-3" data-sub="${escapeHtml(s.id)}">
        <div data-details class="text-sm font-semibold text-white">${escapeHtml(s.title)} <span class="font-normal text-zinc-400">&middot; ${escapeHtml(s.artist)}${s.year ? ` &middot; ${escapeHtml(s.year)}` : ""}</span></div>
        <div class="mt-0.5 text-[11px] text-zinc-500"><code class="text-zinc-300">${escapeHtml(s.albumSlug || "")}</code> &middot; ${escapeHtml(s.genre || "")}${
          s.job?.attempts > 1 ? ` &middot; attempt ${s.job.attempts}` : ""
        }</div>
      </td>
      <td class="py-2.5 pr-3">${importChip(state)}</td>
      <td class="py-2.5 pr-3 text-xs">
        ${s.job?.error ? `<p class="${state === "failed" ? "text-rose-300" : "text-zinc-400"}">${escapeHtml(s.job.error)}</p>` : ""}
        ${warnings.length ? `<ul class="mt-1 list-disc space-y-0.5 pl-4 text-amber-200/90">${warnings.map((x) => `<li>${escapeHtml(x)}</li>`).join("")}</ul>` : ""}
      </td>
      <td class="py-2.5 text-right"><div class="flex justify-end gap-2">${
        state === "waiting" || state === "failed"
          ? `<button type="button" data-edit-import="${escapeHtml(s.id)}" class="${smallBtn}">Edit</button>`
          : ""
      }${action}</div></td>
    </tr>`;
}

async function renderAdminImports({ quiet = false } = {}) {
  clearTimeout(importPollTimer);
  if (!quiet) showAdminView("imports", panel(`<p class="text-sm text-zinc-400">Loading the import queue&hellip;</p>`));
  let data;
  try {
    data = await api("/api/admin/imports");
  } catch (err) {
    return showAdminView("imports", panel(`<p class="text-sm text-rose-300">${escapeHtml(err.message)}</p>`));
  }
  // The admin may have moved on while the request was in flight.
  if (!location.hash.startsWith("#/admin/imports")) return;
  const rows = data.submissions.length
    ? data.submissions.map(importRow).join("")
    : `<tr><td colspan="4" class="py-2 text-sm text-zinc-400">Nothing approved is waiting to be imported.</td></tr>`;
  const recent = (data.recentJobs || [])
    .map(
      (j) => `<li class="flex flex-wrap items-baseline justify-between gap-2 border-b border-zinc-800/70 py-1.5 last:border-0">
        <span class="text-xs text-zinc-300">${escapeHtml(j.title || j.slug)} <span class="text-zinc-500">&middot; ${escapeHtml(j.artist || "")}</span></span>
        <span class="flex items-center gap-2 text-[11px] text-zinc-500">${formatDateTime(j.createdAt)} ${importChip(j.status)}</span>
      </li>`
    )
    .join("");
  const noApple = data.noApple || [];
  const noAppleHtml = noApple.length
    ? panel(`<div class="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 class="text-base font-bold text-white">Albums without an Apple Music match</h3>
          <p class="mt-1 text-sm text-zinc-400">No track previews, and usually a small Wikipedia cover. Finding the album on Apple Music adds both: the Apple ID, and Apple's 1000&times;1000 cover when it's larger.</p>
        </div>
        ${noApple.length > 1 ? `<button type="button" data-apple-all class="rounded-xl bg-emerald-500/90 px-3 py-2 text-xs font-semibold text-black hover:bg-emerald-400">Find all on Apple Music</button>` : ""}
      </div>
      <ul class="mt-3">${noApple
        .map(
          (a) => `<li data-apple-row="${escapeHtml(a.slug)}" class="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800/70 py-2 last:border-0">
            <span class="text-sm text-zinc-200">${escapeHtml(a.title)} <span class="text-zinc-400">&middot; ${escapeHtml(a.artist)}</span> <span class="text-[11px] text-zinc-500">&middot; cover ${escapeHtml(a.coverWidth || "?")}px</span></span>
            <span class="flex items-center gap-2"><span data-apple-status class="text-[11px] text-zinc-400"></span><a href="#/admin/albums/${encodeURIComponent(a.slug)}" class="${smallBtn} inline-block">Edit album</a><button type="button" data-apple-find="${escapeHtml(a.slug)}" class="${smallBtn}">Find on Apple Music</button></span>
          </li>`
        )
        .join("")}</ul>`)
    : "";
  showAdminView(
    "imports",
    `<div class="space-y-4">
      ${panel(`<h3 class="text-base font-bold text-white">Imports</h3>
        <p class="mt-1 text-sm text-zinc-400">Approving an album imports it automatically: the tracks, credits and cover are fetched from Wikipedia and iTunes, checked, and published to the catalogue. Failed imports can be retried.</p>
        ${data.queueConfigured ? "" : `<p class="mt-2 text-xs text-rose-300">The import queue isn't configured on this deployment, so imports can't run.</p>`}
        <div class="mt-3 overflow-x-auto">
          <table class="w-full text-left">
            <thead><tr class="border-b border-zinc-800 text-[10px] uppercase tracking-wider text-zinc-500">
              <th class="py-1.5 pr-3 font-semibold">Album</th><th class="py-1.5 pr-3 font-semibold">Status</th><th class="py-1.5 pr-3 font-semibold">Details</th><th class="py-1.5"></th>
            </tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </div>`)}
      ${noAppleHtml}
      ${recent ? panel(`<h3 class="text-base font-bold text-white">Recent import jobs</h3><ul class="mt-2">${recent}</ul>`) : ""}
    </div>`
  );
  const findOnApple = async (album) => {
    const row = view.account.querySelector(`[data-apple-row="${CSS.escape(album.slug)}"]`);
    const status = row?.querySelector("[data-apple-status]");
    const button = row?.querySelector("[data-apple-find]");
    if (button) button.disabled = true;
    if (status) status.textContent = "Looking it up…";
    const hit = await appleMatch(album);
    if (!hit || hit.error) {
      if (status) status.textContent = hit?.error ? `Apple lookup failed: ${hit.error}` : "Not found on Apple Music";
      if (button) button.disabled = false;
      return false;
    }
    try {
      const path = `/api/admin/albums/${encodeURIComponent(album.slug)}`;
      await api(path, { method: "PUT", body: { apple_id: hit.appleId } });
      // Apple's artwork is 1000×1000; only replace a smaller cover.
      if (!album.coverWidth || album.coverWidth < 1000) await api(`${path}/cover`, { method: "POST", body: { url: hit.artworkUrl } });
      if (status) status.textContent = `Matched: ${hit.source.replace(/^iTunes: /, "")}`;
      row?.querySelector("[data-apple-find]")?.remove();
      return true;
    } catch (err) {
      if (status) status.textContent = err.message;
      if (button) button.disabled = false;
      return false;
    }
  };
  view.account.querySelectorAll("[data-apple-find]").forEach((btn) =>
    btn.addEventListener("click", () => {
      clearTimeout(importPollTimer); // a background refresh would wipe the results
      findOnApple(noApple.find((a) => a.slug === btn.dataset.appleFind));
    })
  );
  view.account.querySelector("[data-apple-all]")?.addEventListener("click", async (e) => {
    clearTimeout(importPollTimer);
    const btn = e.currentTarget;
    btn.disabled = true;
    let matched = 0;
    for (const [i, album] of noApple.entries()) {
      btn.textContent = `Finding ${i + 1} of ${noApple.length}…`;
      if (view.account.querySelector(`[data-apple-row="${CSS.escape(album.slug)}"] [data-apple-find]`) && (await findOnApple(album))) matched++;
    }
    btn.textContent = `Matched ${matched} of ${noApple.length}`;
  });
  view.account.querySelectorAll("[data-edit-import]").forEach((btn) => {
    const s = data.submissions.find((x) => x.id === btn.dataset.editImport);
    btn.addEventListener("click", () => {
      clearTimeout(importPollTimer); // a background refresh would wipe the form
      editSubmissionDetails(btn.closest("tr").querySelector("[data-details]"), s, () => renderAdminImports({ quiet: true }));
    });
  });
  view.account.querySelectorAll("[data-import]").forEach((btn) =>
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      try {
        const sub = data.submissions.find((x) => x.id === btn.dataset.import);
        const apple = sub ? await appleMatch(sub) : undefined;
        await api(`/api/admin/imports/${encodeURIComponent(btn.dataset.import)}`, { method: "POST", body: { apple } });
        showToast("Import queued");
      } catch (err) {
        showToast(err.message);
      }
      renderAdminImports({ quiet: true });
    })
  );
  const busy = data.submissions.some((s) => ["queued", "running"].includes(importState(s)));
  if (busy) importPollTimer = setTimeout(() => location.hash.startsWith("#/admin/imports") && renderAdminImports({ quiet: true }), IMPORT_POLL_MS);
}

// --- Comments moderation ---

const smallBtn = "rounded-lg border border-zinc-700 px-2.5 py-1 text-[11px] font-semibold text-zinc-300 transition hover:text-white";

function formatDateTime(ms) {
  return new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/** One comment card for the moderation lists (all user content escaped). */
function adminCommentCard(c) {
  const album = CATALOG.get(c.albumSlug);
  const status = c.deletedAt
    ? `<span class="text-rose-300">${c.deletedByAuthor ? "Deleted by author" : `Removed: ${escapeHtml(c.deleteReason || "")}`}</span>`
    : c.hidden
      ? `<span class="text-amber-300">Hidden pending review</span>`
      : `<span class="text-emerald-300">Visible</span>`;
  const reports = c.reportCount
    ? `<span class="text-amber-200">${c.reportCount} report${c.reportCount === 1 ? "" : "s"}${c.reviewedAt ? " &middot; reviewed" : ""}</span>${
        c.reportReasons.length ? `<span class="block text-zinc-400">“${c.reportReasons.map(escapeHtml).join("” · “")}”</span>` : ""
      }`
    : "";
  return `<article data-comment-id="${escapeHtml(c.id)}" class="rounded-2xl border border-zinc-800/80 bg-[#121216] p-4">
    <div class="flex flex-wrap items-baseline justify-between gap-2 text-[11px] text-zinc-500">
      <span><a href="#/admin/users/${encodeURIComponent(c.author.handle)}" class="font-semibold text-zinc-200 hover:text-white">${escapeHtml(c.author.name)} @${escapeHtml(c.author.handle)}</a>${c.author.commentsBlocked ? ` <span class="text-rose-300">(blocked)</span>` : ""}
        on <button type="button" data-open-album="${escapeHtml(c.albumSlug)}" class="text-zinc-300 underline-offset-2 hover:underline">${escapeHtml(album ? album.title : c.albumSlug)}</button></span>
      <span>${escapeHtml(formatDateTime(c.createdAt))}</span>
    </div>
    <p class="mt-2 whitespace-pre-wrap break-words text-sm text-zinc-100">${escapeHtml(c.body)}</p>
    <div class="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px]">
      <span class="space-x-2">${status} ${reports}</span>
      <span class="flex gap-2">
        ${c.deletedAt || c.hidden || c.reportCount ? `<button type="button" data-action="restore" class="${smallBtn}">${c.deletedAt ? "Restore" : "Keep (mark reviewed)"}</button>` : ""}
        ${c.deletedAt ? "" : `<button type="button" data-action="delete" class="${smallBtn} hover:border-rose-500/50 hover:text-rose-300">Delete</button>`}
      </span>
    </div>
  </article>`;
}

/** Wires restore/delete/open-album buttons inside a container; calls reload after a change. */
function bindAdminCommentActions(root, reload) {
  root.querySelectorAll("[data-open-album]").forEach((btn) =>
    btn.addEventListener("click", () => {
      location.hash = "#/";
      account.onOpenAlbum?.(btn.dataset.openAlbum);
    })
  );
  root.querySelectorAll("[data-comment-id] [data-action]").forEach((btn) =>
    btn.addEventListener("click", async () => {
      const id = btn.closest("[data-comment-id]").dataset.commentId;
      try {
        if (btn.dataset.action === "delete") {
          const reason = prompt("Reason for removing this comment (kept for the record):", "");
          if (reason === null) return;
          if (!reason.trim()) return showToast("A reason is required");
          await api(`/api/admin/comments/${encodeURIComponent(id)}`, { method: "DELETE", body: { reason } });
          showToast("Comment removed");
        } else {
          await api(`/api/admin/comments/${encodeURIComponent(id)}/restore`, { method: "POST" });
          showToast("Comment restored");
        }
        refreshAttention();
        reload();
      } catch (err) {
        showToast(err.message);
      }
    })
  );
}

async function renderAdminComments(filter = "recent") {
  const filterTab = (f, label) =>
    `<a href="#/admin/comments${f === "reported" ? "/reported" : ""}" data-filter="${f}" class="rounded-lg px-3 py-1.5 text-xs font-semibold transition ${f === filter ? "bg-zinc-800 text-white" : "text-zinc-400 hover:text-white"}">${label}</a>`;
  const header = `<div class="mb-3 inline-flex rounded-xl border border-zinc-800 bg-[#09090b] p-1">${filterTab("recent", "Recent")}${filterTab("reported", "Reported")}</div>`;
  showAdminView("comments", `${header}${panel(`<p class="text-sm text-zinc-400">Loading comments&hellip;</p>`)}`);
  const comments = [];
  let nextBefore = null;
  const load = async () => {
    const q = new URLSearchParams({ filter });
    if (nextBefore) q.set("before", String(nextBefore));
    const data = await api(`/api/admin/comments?${q}`);
    comments.push(...data.comments);
    nextBefore = data.nextBefore;
  };
  const draw = () => {
    const cards = comments.length
      ? comments.map(adminCommentCard).join("")
      : `<p class="text-sm text-zinc-400">${filter === "reported" ? "No reported comments." : "No comments yet."}</p>`;
    showAdminView(
      "comments",
      `${header}<div class="space-y-3">${cards}</div>${nextBefore ? `<button id="adminCommentsMore" type="button" class="${smallBtn} mt-3">Load more</button>` : ""}`
    );
    bindAdminCommentActions(view.account, () => renderAdminComments(filter));
    document.getElementById("adminCommentsMore")?.addEventListener("click", async () => {
      try {
        await load();
        draw();
      } catch (err) {
        showToast(err.message);
      }
    });
  };
  try {
    await load();
  } catch (err) {
    return showAdminView("comments", `${header}${panel(`<p class="text-sm text-rose-300">${escapeHtml(err.message)}</p>`)}`);
  }
  draw();
}

// --- Albums: browse and edit the D1 catalogue (src/album-admin.js) ---

const ALBUM_THUMB_PX = 250;
const fieldInput =
  "w-full rounded-lg border border-zinc-800 bg-[#09090b] px-2.5 py-1.5 text-xs text-zinc-100 placeholder-zinc-500 outline-none focus:border-zinc-600";
const fieldLabel = "block text-[11px] font-semibold uppercase tracking-wider text-zinc-500";
const albumBadge = (label, cls) => `<span class="inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[10px] font-bold ${cls}">${label}</span>`;
let albumSearchTimer = null;

/** fetch() for the album admin API that keeps field errors ({ errors }) on the thrown error. */
async function albumApi(path, { method = "GET", body, raw } = {}) {
  const res = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: raw ? { "Content-Type": raw.type } : body !== undefined ? { "Content-Type": "application/json" } : {},
    body: raw || (body !== undefined ? JSON.stringify(body) : undefined),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const err = new ApiError(res.status, data?.error || `Request failed (${res.status})`);
    err.errors = data?.errors || null;
    throw err;
  }
  return data;
}

function albumBadges(a) {
  return [
    a.hidden ? albumBadge("Hidden", "border-rose-500/40 bg-rose-500/10 text-rose-200") : "",
    a.track_source === "canonical" ? albumBadge("Hand-checked", "border-emerald-500/40 bg-emerald-500/10 text-emerald-200") : "",
    a.inSourceLists ? albumBadge("On source lists", "border-sky-500/40 bg-sky-500/10 text-sky-200") : "",
  ].join(" ");
}

function adminAlbumRow(a) {
  const thumb = a.thumb
    ? `<img src="${escapeHtml(a.thumb)}" alt="" loading="lazy" class="h-10 w-10 shrink-0 rounded object-cover" />`
    : `<div class="h-10 w-10 shrink-0 rounded bg-zinc-800"></div>`;
  return `<li class="flex items-center gap-3 border-b border-zinc-800/70 py-2 last:border-0">
      ${thumb}
      <div class="min-w-0 flex-1">
        <div class="truncate text-sm font-semibold text-white">${escapeHtml(a.title)} <span class="font-normal text-zinc-400">&middot; ${escapeHtml(a.artist)}</span></div>
        <div class="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-zinc-500">${escapeHtml(a.year ?? "")} ${albumBadges(a)}</div>
      </div>
      <a href="#/admin/albums/${encodeURIComponent(a.slug)}" class="${smallBtn}">Edit</a>
    </li>`;
}

/** #/admin/albums and #/admin/albums/q/<query>: search and page through every album. */
async function renderAdminAlbums(query = "") {
  showAdminView(
    "albums",
    panel(`<div class="flex flex-wrap items-center justify-between gap-2">
        <h3 class="text-base font-bold text-white">Albums</h3>
        <input id="adminAlbumSearch" value="${escapeHtml(query)}" maxlength="100" placeholder="Search title, artist or slug" aria-label="Search albums" class="${fieldInput} max-w-xs" />
      </div>
      <p id="adminAlbumCount" class="mt-1 text-xs text-zinc-500"></p>
      <ul id="adminAlbumList" class="mt-2"><li class="py-2 text-sm text-zinc-400">Loading albums&hellip;</li></ul>
      <button type="button" id="adminAlbumMore" class="${smallBtn} mt-3 hidden">Load more</button>`)
  );
  const search = document.getElementById("adminAlbumSearch");
  const list = document.getElementById("adminAlbumList");
  const more = document.getElementById("adminAlbumMore");
  const count = document.getElementById("adminAlbumCount");
  let offset = 0;
  const load = async () => {
    more.disabled = true;
    let data;
    try {
      data = await albumApi(`/api/admin/albums?q=${encodeURIComponent(query)}&offset=${offset}`);
    } catch (err) {
      list.innerHTML = `<li class="py-2 text-sm text-rose-300">${escapeHtml(err.message)}</li>`;
      return;
    }
    if (!offset) list.innerHTML = "";
    list.insertAdjacentHTML("beforeend", data.albums.map(adminAlbumRow).join(""));
    if (!data.total) list.innerHTML = `<li class="py-2 text-sm text-zinc-400">No albums found.</li>`;
    offset += data.albums.length;
    count.textContent = `${data.total} album${data.total === 1 ? "" : "s"}${query ? ` matching \u201c${query}\u201d` : ""}`;
    more.classList.toggle("hidden", offset >= data.total);
    more.disabled = false;
  };
  more.addEventListener("click", load);
  search.addEventListener("input", () => {
    clearTimeout(albumSearchTimer);
    albumSearchTimer = setTimeout(() => {
      const q = search.value.trim();
      // replaceState keeps the search in the URL without re-rendering (and losing focus).
      history.replaceState(null, "", q ? `#/admin/albums/q/${encodeURIComponent(q)}` : "#/admin/albums");
      query = q;
      offset = 0;
      load();
    }, 300);
  });
  if (query) search.focus();
  await load();
}

function trackRowHtml(t, i) {
  return `<tr data-track class="border-b border-zinc-800/70 align-top last:border-0">
      <td class="py-1.5 pr-2 text-xs text-zinc-500" data-number>${i + 1}</td>
      <td class="py-1.5 pr-2"><input data-k="title" value="${escapeHtml(t.title)}" maxlength="200" aria-label="Title" class="${fieldInput}" /></td>
      <td class="w-20 py-1.5 pr-2"><input data-k="duration" value="${escapeHtml(t.duration)}" maxlength="5" placeholder="m:ss" aria-label="Duration" class="${fieldInput}" /></td>
      <td class="py-1.5 pr-2"><input data-k="writer" value="${escapeHtml(t.writer)}" maxlength="300" aria-label="Writer" class="${fieldInput}" /></td>
      <td class="py-1.5 pr-2"><input data-k="credit" value="${escapeHtml(t.credit)}" maxlength="300" aria-label="Credit" class="${fieldInput}" /></td>
      <td class="whitespace-nowrap py-1.5 text-right">
        <button type="button" data-move="-1" class="${smallBtn}" aria-label="Move up">&uarr;</button>
        <button type="button" data-move="1" class="${smallBtn}" aria-label="Move down">&darr;</button>
        <button type="button" data-remove class="${smallBtn} hover:border-rose-500/50 hover:text-rose-300" aria-label="Remove track">&times;</button>
      </td>
    </tr>`;
}

function personRowHtml(p) {
  return `<li data-person class="flex gap-2 py-1">
      <input data-k="name" value="${escapeHtml(p.name)}" maxlength="200" placeholder="Name" aria-label="Name" class="${fieldInput}" />
      <input data-k="roles" value="${escapeHtml(p.roles)}" maxlength="300" placeholder="Roles" aria-label="Roles" class="${fieldInput}" />
      <button type="button" data-remove class="${smallBtn} hover:border-rose-500/50 hover:text-rose-300" aria-label="Remove">&times;</button>
    </li>`;
}

/** Scales an image so its longest side is ALBUM_THUMB_PX (keeping its shape) and returns a JPEG blob. */
async function makeThumb(src) {
  const img = new Image();
  img.decoding = "async";
  img.src = src;
  await img.decode();
  const scale = Math.min(1, ALBUM_THUMB_PX / Math.max(img.naturalWidth, img.naturalHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Could not make a thumbnail"))), "image/jpeg", 0.82));
}

function formatEdit(e) {
  return `<li class="flex justify-between gap-2 border-b border-zinc-800/70 py-1 text-xs last:border-0">
      <span class="text-zinc-300">${escapeHtml(e.action)}${e.admin ? ` <span class="text-zinc-500">by @${escapeHtml(e.admin)}</span>` : ""}</span>
      <span class="text-zinc-500">${formatDateTime(e.created_at)}</span>
    </li>`;
}

/** #/admin/albums/<slug>: details, cover, tracks, personnel, hide/delete. */
async function renderAdminAlbumEditor(slug) {
  showAdminView("albums", panel(`<p class="text-sm text-zinc-400">Loading the album&hellip;</p>`));
  let data;
  try {
    data = await albumApi(`/api/admin/albums/${encodeURIComponent(slug)}`);
  } catch (err) {
    return showAdminView("albums", panel(`<p class="text-sm text-rose-300">${escapeHtml(err.message)}</p><a href="#/admin/albums" class="${smallBtn} mt-3 inline-block">&larr; All albums</a>`));
  }
  if (location.hash !== `#/admin/albums/${encodeURIComponent(slug)}`) return;
  const { album: a, usage, edits } = data;
  const genres = Object.keys(GENRE_STYLES);
  const genreOptions = [...(genres.includes(a.genre) ? [] : [`<option value="" selected>Choose a genre</option>`]), ...genres.map((g) => `<option value="${escapeHtml(g)}" ${g === a.genre ? "selected" : ""}>${escapeHtml(g)}</option>`)].join("");
  const onSource = usage.sourceLists.length > 0;
  const deleteBlockers = [
    onSource ? `ranked on ${usage.sourceLists.join(", ")}` : "",
    usage.userLists ? `on ${usage.userLists} user list${usage.userLists === 1 ? "" : "s"}` : "",
    usage.comments ? `${usage.comments} comment${usage.comments === 1 ? "" : "s"}` : "",
  ].filter(Boolean);
  const people = a.personnel || { musicians: [], production: [] };
  const field = (name, label, value, extra = "") =>
    `<label class="block"><span class="${fieldLabel}">${label}</span><input name="${name}" value="${escapeHtml(value ?? "")}" ${extra} class="${fieldInput} mt-1" /></label>`;

  showAdminView(
    "albums",
    `<div class="space-y-4">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <a href="#/admin/albums" class="${smallBtn}">&larr; All albums</a>
        <a href="/album/${encodeURIComponent(a.slug)}" target="_blank" rel="noopener" class="${smallBtn}">View album page</a>
      </div>
      <form id="albumEditForm" class="space-y-4" novalidate>
        ${panel(`<div class="flex flex-wrap items-center gap-2"><h3 class="text-base font-bold text-white">${escapeHtml(a.title)} <span class="font-normal text-zinc-400">&middot; ${escapeHtml(a.artist)}</span></h3> ${albumBadges({ ...a, inSourceLists: onSource })}</div>
          <p class="mt-1 text-[11px] text-zinc-500"><code class="text-zinc-300">${escapeHtml(a.slug)}</code> (the slug can't be changed)</p>
          <div class="mt-3 grid gap-3 sm:grid-cols-2">
            ${field("title", "Title", a.title, 'maxlength="200" required')}
            ${field("artist", "Artist", a.artist, 'maxlength="200" required')}
            ${field("year", "Year", a.year, 'inputmode="numeric" maxlength="4"')}
            <label class="block"><span class="${fieldLabel}">Genre</span><select name="genre" class="${fieldInput} mt-1">${genreOptions}</select></label>
            ${field("label", "Label", a.label, 'maxlength="200"')}
            <label class="flex items-center gap-2 self-end text-xs text-zinc-300"><input type="checkbox" name="canonical" ${a.track_source === "canonical" ? "checked" : ""} /> Hand-checked (canonical) tracks</label>
            <label class="block"><span class="${fieldLabel}">Apple Music album ID (track previews)</span>
              <span class="mt-1 flex items-center gap-2"><input name="apple_id" value="${escapeHtml(a.apple_id ?? "")}" inputmode="numeric" maxlength="15" placeholder="e.g. 1122775993" class="${fieldInput}" />
              ${a.apple_id ? `<a href="https://music.apple.com/album/${encodeURIComponent(a.apple_id)}" target="_blank" rel="noopener" class="shrink-0 text-xs font-semibold text-zinc-400 underline hover:text-white">Test</a>` : ""}</span></label>
          </div>
          <label class="mt-3 block"><span class="${fieldLabel}">Archive note</span><textarea name="note" maxlength="500" rows="3" class="${fieldInput} mt-1">${escapeHtml(a.note ?? "")}</textarea></label>`)}

        ${panel(`<h3 class="text-base font-bold text-white">Cover</h3>
          <div class="mt-3 flex flex-wrap gap-4">
            <img id="albumCoverImg" src="${escapeHtml(a.cover || "")}" alt="" class="h-40 w-40 rounded-lg bg-zinc-800 object-cover ${a.cover ? "" : "hidden"}" />
            <div class="min-w-0 flex-1 space-y-2 text-xs text-zinc-400">
              <p id="albumCoverInfo">${a.cover ? `${escapeHtml(a.cover_width)}&times;${escapeHtml(a.cover_height)} &middot; ${escapeHtml(a.cover_source || "unknown source")}${a.thumb ? "" : " &middot; no thumbnail"}` : "No cover yet."}</p>
              <label class="block"><span class="${fieldLabel}">Upload image (JPEG or PNG, at least 300 px)</span><input type="file" id="albumCoverFile" accept="image/jpeg,image/png" class="mt-1 text-xs text-zinc-300" /></label>
              <div class="flex gap-2"><input id="albumCoverUrl" type="url" placeholder="https://…" aria-label="Image URL" class="${fieldInput}" /><button type="button" id="albumCoverUrlBtn" class="${smallBtn} whitespace-nowrap">Use image from URL</button></div>
            </div>
          </div>`)}

        ${panel(`<div class="flex items-center justify-between gap-2"><h3 class="text-base font-bold text-white">Tracks</h3><button type="button" id="albumAddTrack" class="${smallBtn}">Add track</button></div>
          <div class="mt-3 overflow-x-auto">
            <table class="w-full text-left">
              <thead><tr class="border-b border-zinc-800 text-[10px] uppercase tracking-wider text-zinc-500">
                <th class="py-1.5 pr-2 font-semibold">#</th><th class="py-1.5 pr-2 font-semibold">Title</th><th class="py-1.5 pr-2 font-semibold">Length</th><th class="py-1.5 pr-2 font-semibold">Writer</th><th class="py-1.5 pr-2 font-semibold">Credit</th><th class="py-1.5"></th>
              </tr></thead>
              <tbody id="albumTracks">${a.tracks.map(trackRowHtml).join("")}</tbody>
            </table>
          </div>`)}

        ${panel(`<h3 class="text-base font-bold text-white">Personnel</h3>
          <div class="mt-3 grid gap-4 md:grid-cols-2">
            ${["musicians", "production"]
              .map(
                (g) => `<div><div class="flex items-center justify-between"><span class="${fieldLabel}">${g === "musicians" ? "Musicians" : "Production"}</span><button type="button" data-add-person="${g}" class="${smallBtn}">Add</button></div>
                  <ul data-people="${g}" class="mt-1">${(people[g] || []).map(personRowHtml).join("")}</ul></div>`
              )
              .join("")}
          </div>`)}

        ${panel(`<div id="albumErrors" class="mb-3 hidden rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200"></div>
          <div class="flex flex-wrap items-center gap-3">
            <button type="submit" id="albumSave" class="rounded-lg bg-emerald-500/90 px-4 py-2 text-xs font-semibold text-black hover:bg-emerald-400">Save changes</button>
            <span class="text-[11px] text-zinc-500">Changes show on the site straight away; reload the archive tab to see them there.</span>
          </div>`)}
      </form>

      ${panel(`<h3 class="text-base font-bold text-rose-200">Danger zone</h3>
        <div class="mt-3 flex flex-wrap items-start gap-4">
          <div class="space-y-1">
            <button type="button" id="albumHide" class="${smallBtn} hover:border-rose-500/50 hover:text-rose-300 disabled:cursor-not-allowed disabled:opacity-50" ${!a.hidden && onSource ? "disabled" : ""}>${a.hidden ? "Unhide album" : "Hide album"}</button>
            ${!a.hidden && onSource ? `<p class="max-w-xs text-[11px] text-zinc-500">Can't hide: it's ranked on ${escapeHtml(usage.sourceLists.join(", "))}, so hiding it would break the rankings.</p>` : ""}
          </div>
          <div class="space-y-1">
            <button type="button" id="albumDelete" class="${smallBtn} hover:border-rose-500/50 hover:text-rose-300 disabled:cursor-not-allowed disabled:opacity-50" ${deleteBlockers.length ? "disabled" : ""}>Delete album</button>
            ${deleteBlockers.length ? `<p class="max-w-xs text-[11px] text-zinc-500">Can't delete: ${escapeHtml(deleteBlockers.join("; "))}. Hide it instead.</p>` : ""}
          </div>
        </div>
        <h4 class="mt-4 ${fieldLabel}">Recent edits</h4>
        <ul class="mt-1">${edits.length ? edits.map(formatEdit).join("") : `<li class="text-xs text-zinc-500">No edits yet.</li>`}</ul>`)}
    </div>`
  );

  const form = document.getElementById("albumEditForm");
  const tracks = document.getElementById("albumTracks");
  const renumber = () => tracks.querySelectorAll("[data-number]").forEach((td, i) => (td.textContent = String(i + 1)));
  tracks.addEventListener("click", (e) => {
    const row = e.target.closest("[data-track]");
    if (!row) return;
    if (e.target.closest("[data-remove]")) row.remove();
    const move = e.target.closest("[data-move]");
    if (move) {
      if (move.dataset.move === "-1" && row.previousElementSibling) row.previousElementSibling.before(row);
      if (move.dataset.move === "1" && row.nextElementSibling) row.nextElementSibling.after(row);
    }
    renumber();
  });
  document.getElementById("albumAddTrack").addEventListener("click", () => {
    tracks.insertAdjacentHTML("beforeend", trackRowHtml({ title: "", duration: "", writer: "", credit: "" }, tracks.children.length));
    tracks.lastElementChild.querySelector("input").focus();
  });
  form.querySelectorAll("[data-people]").forEach((ul) => ul.addEventListener("click", (e) => e.target.closest("[data-remove]") && e.target.closest("[data-person]").remove()));
  form.querySelectorAll("[data-add-person]").forEach((btn) =>
    btn.addEventListener("click", () => {
      const ul = form.querySelector(`[data-people="${btn.dataset.addPerson}"]`);
      ul.insertAdjacentHTML("beforeend", personRowHtml({ name: "", roles: "" }));
      ul.lastElementChild.querySelector("input").focus();
    })
  );

  const values = (el) => Object.fromEntries([...el.querySelectorAll("[data-k]")].map((i) => [i.dataset.k, i.value]));
  const errorBox = document.getElementById("albumErrors");
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = form.elements;
    const body = {
      title: f.title.value,
      artist: f.artist.value,
      year: f.year.value.trim(),
      genre: f.genre.value,
      label: f.label.value,
      note: f.note.value,
      track_source: f.canonical.checked ? "canonical" : "wikipedia",
      apple_id: f.apple_id.value.trim() || null,
      tracks: [...tracks.querySelectorAll("[data-track]")].map(values),
      personnel: Object.fromEntries(["musicians", "production"].map((g) => [g, [...form.querySelectorAll(`[data-people="${g}"] [data-person]`)].map(values)])),
    };
    form.querySelectorAll(".border-rose-500").forEach((el) => el.classList.remove("border-rose-500"));
    errorBox.classList.add("hidden");
    const save = document.getElementById("albumSave");
    save.disabled = true;
    try {
      await albumApi(`/api/admin/albums/${encodeURIComponent(slug)}`, { method: "PUT", body });
      showToast("Album saved");
      renderAdminAlbumEditor(slug);
    } catch (err) {
      save.disabled = false;
      const errors = err.errors || {};
      // Highlight the inputs the field errors point at ("title", "tracks.3.duration", "personnel.musicians.2.name").
      for (const key of Object.keys(errors)) {
        const [group, n, k] = key.split(".");
        let input = null;
        if (group === "tracks" && n) input = tracks.children[Number(n) - 1]?.querySelector(`[data-k="${k || "title"}"]`);
        else if (group === "personnel" && k) input = form.querySelector(`[data-people="${n}"]`)?.children[Number(k) - 1]?.querySelector(`[data-k="${key.split(".")[3] || "name"}"]`);
        else input = f[group] || null;
        input?.classList?.add("border-rose-500");
      }
      const items = Object.entries(errors).map(([k, m]) => `<li><code>${escapeHtml(k)}</code>: ${escapeHtml(m)}</li>`);
      errorBox.innerHTML = `<p class="font-semibold">${escapeHtml(err.message)}</p>${items.length ? `<ul class="mt-1 list-disc pl-4">${items.join("")}</ul>` : ""}`;
      errorBox.classList.remove("hidden");
    }
  });

  // Covers: the server stores the image; when the source has no thumbnail the browser makes one.
  const coverImg = document.getElementById("albumCoverImg");
  const coverInfo = document.getElementById("albumCoverInfo");
  const uploadThumb = async (src) => {
    const blob = await makeThumb(src);
    await albumApi(`/api/admin/albums/${encodeURIComponent(slug)}/thumb`, { method: "POST", raw: blob });
  };
  const sendCover = async (options, localSrc) => {
    coverInfo.textContent = "Uploading…";
    try {
      const r = await albumApi(`/api/admin/albums/${encodeURIComponent(slug)}/cover`, { method: "POST", ...options });
      coverImg.src = localSrc || r.cover;
      coverImg.classList.remove("hidden");
      let thumbNote = "";
      if (r.needsThumb) {
        coverInfo.textContent = "Making a thumbnail…";
        try {
          await uploadThumb(localSrc || r.cover);
        } catch (err) {
          thumbNote = ` · thumbnail failed: ${err.message}`;
        }
      }
      coverInfo.textContent = `${r.width}×${r.height} · ${r.source}${thumbNote}`;
      showToast("Cover replaced");
    } catch (err) {
      coverInfo.textContent = err.message;
    }
  };
  document.getElementById("albumCoverFile").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    if (!["image/jpeg", "image/png"].includes(file.type)) return showToast("Choose a JPEG or PNG image");
    const local = URL.createObjectURL(file);
    await sendCover({ raw: file }, local);
    e.target.value = "";
  });
  document.getElementById("albumCoverUrlBtn").addEventListener("click", () => {
    const url = document.getElementById("albumCoverUrl").value.trim();
    if (url) sendCover({ body: { url } });
  });

  document.getElementById("albumHide").addEventListener("click", async () => {
    try {
      await albumApi(`/api/admin/albums/${encodeURIComponent(slug)}/${a.hidden ? "unhide" : "hide"}`, { method: "POST" });
      showToast(a.hidden ? "Album visible again" : "Album hidden");
      renderAdminAlbumEditor(slug);
    } catch (err) {
      showToast(err.message);
    }
  });
  document.getElementById("albumDelete").addEventListener("click", async () => {
    const typed = window.prompt(`This deletes ${a.title} from the catalogue. Type the slug (${a.slug}) to confirm.`);
    if (typed === null) return;
    if (typed.trim() !== a.slug) return showToast("The slug didn't match; nothing was deleted");
    try {
      await albumApi(`/api/admin/albums/${encodeURIComponent(slug)}`, { method: "DELETE" });
      showToast("Album deleted");
      location.hash = "#/admin/albums";
    } catch (err) {
      showToast(err.message);
    }
  });
}

// --- Users: search, comment counts, blocking ---

async function renderAdminUsers(query = "") {
  const input =
    "w-full max-w-xs rounded-lg border border-zinc-800 bg-[#09090b] px-2.5 py-1.5 text-xs text-zinc-100 placeholder-zinc-500 outline-none focus:border-zinc-600";
  showAdminView(
    "users",
    `<form id="adminUserSearch" class="mb-3 flex gap-2">
      <input name="q" value="${escapeHtml(query)}" maxlength="80" placeholder="Search by handle or name" aria-label="Search users" class="${input}" />
      <button class="${smallBtn}">Search</button>
    </form>
    <div id="adminUserResults">${panel(`<p class="text-sm text-zinc-400">Loading users&hellip;</p>`)}</div>`
  );
  document.getElementById("adminUserSearch").addEventListener("submit", (e) => {
    e.preventDefault();
    const q = e.currentTarget.q.value.trim();
    const next = q ? `#/admin/users/${encodeURIComponent(q)}` : "#/admin/users";
    if (location.hash === next) renderAdminUsers(q);
    else location.hash = next;
  });
  const results = document.getElementById("adminUserResults");
  let data;
  try {
    data = await api(`/api/admin/users?q=${encodeURIComponent(query)}`);
  } catch (err) {
    results.innerHTML = panel(`<p class="text-sm text-rose-300">${escapeHtml(err.message)}</p>`);
    return;
  }
  if (!data.users.length) {
    results.innerHTML = panel(`<p class="text-sm text-zinc-400">No users found.</p>`);
    return;
  }
  results.innerHTML = `<div class="space-y-3">${data.users
    .map(
      (u) => `<article data-user-id="${escapeHtml(u.id)}" class="rounded-2xl border border-zinc-800/80 bg-[#121216] p-4">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="text-sm text-white">${escapeHtml(u.name)} <span class="text-zinc-400">@${escapeHtml(u.handle)}</span>${u.isAdmin ? ` <span class="text-[10px] font-semibold uppercase text-fuchsia-300">admin</span>` : ""}
            <span class="block text-[11px] text-zinc-500">${u.commentCount} comment${u.commentCount === 1 ? "" : "s"} &middot; joined ${escapeHtml(new Date(u.createdAt).toLocaleDateString())}${u.commentsBlocked ? ` &middot; <span class="text-rose-300">blocked from commenting</span>` : ""}</span>
          </div>
          <div class="flex gap-2">
            <button type="button" data-action="comments" class="${smallBtn}">View comments</button>
            <button type="button" data-action="block" data-blocked="${u.commentsBlocked ? "1" : "0"}" class="${smallBtn} ${u.commentsBlocked ? "" : "hover:border-rose-500/50 hover:text-rose-300"}">${u.commentsBlocked ? "Unblock commenting" : "Block commenting"}</button>
          </div>
        </div>
        <div data-user-comments class="mt-3 hidden space-y-3"></div>
      </article>`
    )
    .join("")}</div>`;

  results.querySelectorAll("[data-user-id]").forEach((card) => {
    const id = card.dataset.userId;
    const list = card.querySelector("[data-user-comments]");
    const showComments = async () => {
      try {
        const r = await api(`/api/admin/users/${encodeURIComponent(id)}/comments`);
        list.innerHTML = r.comments.length ? r.comments.map(adminCommentCard).join("") : `<p class="text-xs text-zinc-400">No comments.</p>`;
        list.classList.remove("hidden");
        bindAdminCommentActions(list, showComments);
      } catch (err) {
        showToast(err.message);
      }
    };
    card.querySelector('[data-action="comments"]').addEventListener("click", () => {
      if (!list.classList.contains("hidden")) return list.classList.add("hidden");
      showComments();
    });
    card.querySelector('[data-action="block"]').addEventListener("click", async (e) => {
      const blocked = e.currentTarget.dataset.blocked !== "1";
      try {
        await api(`/api/admin/users/${encodeURIComponent(id)}/comments-blocked`, { method: "POST", body: { blocked } });
        showToast(blocked ? "Blocked from commenting" : "Can comment again");
        renderAdminUsers(query);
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
  refreshListBadge();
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
        listsChanged();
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
// Email confirmation, password reset, Account page
// ---------------------------------------------------------------------------

function backLink(href = "#/", label = "Back to the archive") {
  return `<a href="${href}" class="mt-4 inline-block text-xs font-semibold text-zinc-300 hover:text-white">&larr; ${escapeHtml(label)}</a>`;
}

/** Binds a single-form page: runs `handler(values)` on submit and shows errors under the form. */
function bindForm(form, handler) {
  const message = form.querySelector("[data-message]");
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const button = form.querySelector("button[type=submit]");
    button.disabled = true;
    try {
      await handler(Object.fromEntries(new FormData(form)), message);
    } catch (err) {
      setMessage(message, err.message);
    } finally {
      button.disabled = false;
    }
  });
}

function renderVerify(token) {
  showAccountView(
    panel(`<h2 class="text-lg font-extrabold text-white">Confirm your account</h2>
      <p class="mt-1 text-sm text-zinc-400">Enter the password you chose when signing up to finish creating your account.</p>
      <form id="verifyForm" class="mt-4 max-w-sm space-y-2">
        <input name="password" type="password" required autocomplete="current-password" placeholder="Password" class="${inputClass}" />
        <button type="submit" class="${primaryBtn}">Confirm and sign in</button>
        <p data-message class="hidden text-xs" role="status" aria-live="polite"></p>
      </form>${backLink()}`)
  );
  bindForm(document.getElementById("verifyForm"), async ({ password }) => {
    await api("/api/auth/verify", { method: "POST", body: { token, password } });
    showToast("Welcome to Bordawax! Your account is ready.");
    await refreshSession("#/my-lists");
  });
}

function renderReset(token) {
  showAccountView(
    panel(`<h2 class="text-lg font-extrabold text-white">Choose a new password</h2>
      <p class="mt-1 text-sm text-zinc-400">At least 10 characters. You'll be signed out everywhere else.</p>
      <form id="resetForm" class="mt-4 max-w-sm space-y-2">
        <input name="password" type="password" required minlength="10" maxlength="200" autocomplete="new-password" placeholder="New password" class="${inputClass}" />
        <input name="confirm" type="password" required autocomplete="new-password" placeholder="New password again" class="${inputClass}" />
        <button type="submit" class="${primaryBtn}">Set password and sign in</button>
        <p data-message class="hidden text-xs" role="status" aria-live="polite"></p>
      </form>${backLink()}`)
  );
  bindForm(document.getElementById("resetForm"), async ({ password, confirm }, message) => {
    if (password !== confirm) return setMessage(message, "The two passwords don't match");
    await api("/api/auth/password/reset", { method: "POST", body: { token, password } });
    showToast("Password updated. You're signed in.");
    await refreshSession("#/my-lists");
  });
}

function renderAuthError(code) {
  const text = AUTH_ERRORS[code] || "Sign-in didn't work. Please try again.";
  const signedIn = Boolean(account.user);
  showAccountView(
    panel(`<h2 class="text-lg font-extrabold text-white">Couldn't sign you in</h2>
      <p class="mt-1 text-sm text-rose-300">${escapeHtml(text)}</p>
      ${signedIn ? backLink("#/account", "Account") : `<div class="mt-4 max-w-sm">${signInPanel("/#/my-lists")}</div>${backLink()}`}`)
  );
  if (!signedIn) bindSignInPanel(view.account);
}

async function renderAccount() {
  if (!account.user) return requireSignInView("Account");
  showAccountView(panel(`<p class="text-sm text-zinc-400">Loading your account&hellip;</p>`));
  let acct;
  try {
    acct = (await api("/api/account")).account;
  } catch (err) {
    return showAccountView(panel(`<p class="text-sm text-rose-300">${escapeHtml(err.message)}</p>`));
  }
  const connected = new Set(acct.identities.map((i) => i.provider));
  const methodCount = acct.identities.length + (acct.hasPassword ? 1 : 0);
  // Public providers, plus any hidden one this account already uses (so it can still be disconnected).
  const providers = [...new Set([...PUBLIC_PROVIDERS, ...Object.keys(PROVIDER_LABELS).filter((p) => connected.has(p))])];
  const row = "flex flex-wrap items-center justify-between gap-2 rounded-xl border border-zinc-800 bg-zinc-950/60 px-3 py-2.5";
  const smallBtn = "rounded-lg border border-zinc-700 px-2.5 py-1 text-[11px] font-semibold text-zinc-300 transition hover:text-white disabled:opacity-40";

  const methods = providers
    .map((p) => {
      const ident = acct.identities.find((i) => i.provider === p);
      const action = ident
        ? `<button type="button" class="${smallBtn}" data-disconnect="${escapeHtml(p)}" ${methodCount <= 1 ? 'disabled title="Your only way to sign in"' : ""}>Disconnect</button>`
        : p === "dev"
          ? ""
          : `<a href="/api/auth/${escapeHtml(p)}/login?link=1" class="${smallBtn}">Connect</a>`;
      return `<li class="${row}">
        <div><p class="text-sm font-semibold text-white">${escapeHtml(PROVIDER_LABELS[p] || p)}</p>
        <p class="text-[11px] text-zinc-500">${ident ? `Connected${ident.email ? ` &middot; ${escapeHtml(ident.email)}` : ""}` : "Not connected"}</p></div>
        ${action}
      </li>`;
    })
    .join("");

  const canSetPassword = Boolean(acct.email && acct.emailVerified);
  showAccountView(
    `<div class="space-y-4">
      ${panel(`<h2 class="text-lg font-extrabold text-white">Account</h2>
        <p class="mt-1 text-sm text-zinc-400">Signed in as <strong class="text-white">${escapeHtml(acct.name)}</strong> (@${escapeHtml(acct.handle)}).</p>
        <p class="mt-2 text-sm text-zinc-300">Email: ${acct.email ? escapeHtml(acct.email) : '<span class="text-zinc-500">none</span>'}
          ${acct.email ? (acct.emailVerified ? '<span class="ml-1 rounded-md bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">verified</span>' : '<span class="ml-1 rounded-md bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">not verified</span>') : ""}</p>`)}
      ${panel(`<h3 class="text-sm font-bold text-white">Sign-in methods</h3>
        <ul class="mt-3 space-y-2">${methods}
          <li class="${row}"><div><p class="text-sm font-semibold text-white">Email &amp; password</p>
          <p class="text-[11px] text-zinc-500">${acct.hasPassword ? "Password set" : "No password"}</p></div></li>
        </ul>
        <p data-methods-message class="mt-2 hidden text-xs" role="status" aria-live="polite"></p>`)}
      ${panel(`<h3 class="text-sm font-bold text-white">${acct.hasPassword ? "Change password" : "Set a password"}</h3>
        ${canSetPassword
          ? `<form id="passwordForm" class="mt-3 max-w-sm space-y-2">
              ${acct.hasPassword ? `<input name="currentPassword" type="password" required autocomplete="current-password" placeholder="Current password" class="${inputClass}" />` : ""}
              <input name="newPassword" type="password" required minlength="10" maxlength="200" autocomplete="new-password" placeholder="New password (10+ characters)" class="${inputClass}" />
              <button type="submit" class="${primaryBtn}">${acct.hasPassword ? "Change password" : "Set password"}</button>
              <p data-message class="hidden text-xs" role="status" aria-live="polite"></p>
            </form>`
          : `<p class="mt-2 text-xs text-zinc-400">A password needs a verified email address. Connect Google or GitHub first.</p>`}`)}
      ${panel(`<h3 class="text-sm font-bold text-rose-300">Danger zone</h3>
        <p class="mt-1 text-xs text-zinc-400">Permanently delete your account, all your lists and album suggestions. This can't be undone.</p>
        <form id="deleteForm" class="mt-3 flex max-w-sm flex-wrap gap-2">
          <input name="confirm" type="text" autocomplete="off" placeholder="Type DELETE" class="${inputClass} flex-1" />
          <button type="submit" class="rounded-xl bg-rose-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-rose-500 disabled:opacity-50">Delete account</button>
          <p data-message class="hidden w-full text-xs" role="status" aria-live="polite"></p>
        </form>`, "border-rose-900/60")}
    </div>`
  );

  const methodsMessage = view.account.querySelector("[data-methods-message]");
  view.account.querySelectorAll("[data-disconnect]").forEach((b) =>
    b.addEventListener("click", async () => {
      b.disabled = true;
      try {
        await api(`/api/account/identities/${encodeURIComponent(b.dataset.disconnect)}`, { method: "DELETE" });
        showToast(`${PROVIDER_LABELS[b.dataset.disconnect] || "Provider"} disconnected`);
        await refreshSession();
      } catch (err) {
        setMessage(methodsMessage, err.message);
        b.disabled = false;
      }
    })
  );
  const pwForm = document.getElementById("passwordForm");
  if (pwForm) {
    bindForm(pwForm, async (values, message) => {
      await api("/api/account/password", { method: "POST", body: values });
      showToast(acct.hasPassword ? "Password changed. Other devices were signed out." : "Password set");
      await refreshSession();
    });
  }
  bindForm(document.getElementById("deleteForm"), async ({ confirm }, message) => {
    if (confirm !== "DELETE") return setMessage(message, "Type DELETE (in capitals) to confirm");
    await api("/api/account", { method: "DELETE", body: { confirm } });
    account.user = null;
    listsChanged();
    renderAccountArea();
    showToast("Your account has been deleted");
    location.hash = "#/";
  });
}

// ---------------------------------------------------------------------------
// Router & init
// ---------------------------------------------------------------------------

function route() {
  const parts = location.hash.replace(/^#\/?/, "").split("/").filter(Boolean).map(decodeURIComponent);
  if (!parts.length) return showArchive();
  // #/album/<slug>: the archive with that album's pop-up open (links from album pages land here).
  if (parts[0] === "album" && parts.length === 2) {
    showArchive();
    if (account.onOpenAlbum && CATALOG.has(parts[1])) account.onOpenAlbum(parts[1]);
    return;
  }
  if (!account.available) {
    return showAccountView(panel(`<p class="text-sm text-zinc-400">Accounts aren't available on this server.</p><a href="#/" class="mt-3 inline-block text-xs font-semibold text-zinc-300 hover:text-white">&larr; Back to the archive</a>`));
  }
  if (parts[0] === "my-lists" && parts.length === 1) return renderMyLists();
  // #/sign-in/quiz: from the quiz page, which then reopens with your scores (fixed page only).
  if (parts[0] === "sign-in" && parts[1] === "quiz") {
    if (account.user) return void (location.href = "/quiz");
    return requireSignInView("Sign in to join the leaderboard", { redirect: "/quiz", text: "Members keep their quiz history, earn badges and appear on the daily and all-time leaderboards." });
  }
  // #/sign-in/next/<path>: Sign in from another page's header, then back to that page.
  if (parts[0] === "sign-in" && parts[1] === "next" && parts.length === 3) {
    const next = sitePath(parts[2]);
    if (account.user) return void (location.href = next);
    return requireSignInView("Sign in", { redirect: next });
  }
  if (parts[0] === "my-lists" && parts.length === 2 && Object.hasOwn(COLLECTIONS, parts[1])) return renderCollection(parts[1]);
  if (parts[0] === "my-lists" && parts.length === 2) return renderEditor(parts[1]);
  if (parts[0] === "u" && parts.length === 3) return renderPublicList(parts[1], parts[2]);
  if (parts[0] === "admin") return renderAdmin(parts[1], parts[2], parts[3]);
  if (parts[0] === "account" && parts.length === 1) return renderAccount();
  if (parts[0] === "verify" && parts.length === 2) return renderVerify(parts[1]);
  if (parts[0] === "reset" && parts.length === 2) return renderReset(parts[1]);
  if (parts[0] === "auth-error" && parts.length === 2) return renderAuthError(parts[1]);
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
  // Back from Google or GitHub (or a reload): move anything saved here as a guest.
  if (account.user) await carryGuestData();
  renderAccountArea();
  refreshListBadge();
  refreshAttention({ announce: true });
  window.addEventListener("hashchange", () => {
    closeListPicker();
    route();
  });
  route();
}
