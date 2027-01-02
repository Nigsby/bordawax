/**
 * @fileoverview The signed-in user's record collection: "Own it" / "Want it" on album pop-ups
 * and pages, the ✓ / ♡ marks on album cards, and the Owned and Wish list pages under My Lists.
 * An album is either owned or wanted, never both (src/collections.js). Signed out, the
 * collection is kept in this browser, with a nudge to sign up; signing in moves it to the
 * account (js/guest.js).
 */

import { COLLECTION_KEY, clearGuestNudge, readJson, showGuestNudge, writeJson } from "./guest.js";

const state = { owned: new Set(), wanted: new Set(), loaded: false, loading: null, guest: false };
const listeners = new Set();

export const COLLECTIONS = {
  owned: { title: "Owned", button: "Own it", on: "Owned", icon: "✓", empty: "Press Own it on any album to start your collection." },
  wanted: { title: "Wish list", button: "Want it", on: "On wish list", icon: "♡", empty: "Press Want it on any album you'd like to get." },
};

async function request(method, path, body) {
  const res = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const err = new Error(data?.error || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

function useItems(data) {
  state.owned = new Set((data.owned || []).map((x) => x.album));
  state.wanted = new Set((data.wanted || []).map((x) => x.album));
  state.items = { owned: [...(data.owned || [])], wanted: [...(data.wanted || [])] };
}

/** Calls fn whenever the collection changes (or first loads). Returns an unsubscribe function. */
export function onCollectionChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
const changed = () => listeners.forEach((fn) => fn());

/** Loads the collection (once, unless force): the account's, or signed out, this browser's. */
export async function loadCollection(force = false) {
  if (state.loaded && !force) return state;
  if (!state.loading || force) {
    state.loading = request("GET", "/api/collection")
      .then((data) => {
        useItems(data);
        state.guest = false;
        state.loaded = true;
        changed();
      })
      .catch((err) => {
        if (err.status !== 401) return;
        useItems(readJson(COLLECTION_KEY, {}));
        state.guest = true;
        state.loaded = true;
        changed();
      })
      .finally(() => (state.loading = null));
  }
  await state.loading;
  return state;
}

/** Forgets the collection (on sign-out). */
export function clearCollection() {
  state.owned = new Set();
  state.wanted = new Set();
  state.items = null;
  state.loaded = false;
  changed();
}

/** "owned", "wanted" or null for an album slug. */
export function collectionKind(slug) {
  if (state.owned.has(slug)) return "owned";
  if (state.wanted.has(slug)) return "wanted";
  return null;
}

/** The albums in one collection, newest first: [{ album, at }]. */
export function collectionItems(kind) {
  return (state.items?.[kind] || []).filter((x) => collectionKind(x.album) === kind);
}

/**
 * Puts an album in a collection, moves it from the other one, or (kind null) takes it out.
 * Updates the marks straight away and rolls back if the server refuses.
 */
export async function setCollection(slug, kind) {
  const before = collectionKind(slug);
  const apply = (k) => {
    state.owned.delete(slug);
    state.wanted.delete(slug);
    if (k) state[k].add(slug);
    if (state.items) {
      for (const key of ["owned", "wanted"]) state.items[key] = (state.items[key] || []).filter((x) => x.album !== slug);
      if (k) state.items[k].unshift({ album: slug, at: Date.now() });
    }
    // Guests: saved before listeners run, as some read it back (js/header.js).
    if (state.guest) writeJson(COLLECTION_KEY, state.items);
    changed();
  };
  apply(kind);
  if (state.guest) return;
  try {
    if (kind) await request("PUT", `/api/collection/${encodeURIComponent(slug)}`, { kind });
    else await request("DELETE", `/api/collection/${encodeURIComponent(slug)}`);
    // Again once saved, for listeners that ask the server (js/header.js's count).
    changed();
  } catch (err) {
    apply(before);
    throw err;
  }
}

const BUTTON =
  "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60";
const OFF = "border-white/25 bg-black/30 text-white/90 hover:border-white/60 hover:bg-black/50";
const ON = "border-emerald-300/70 bg-emerald-500/25 text-white";

/**
 * Fills `container` with Own it / Want it toggle buttons for an album and keeps them in step
 * with the collection. Guests' choices are kept in this browser, with a nudge to sign up
 * (`onSignUp` opens the page's sign-in dialog, if it has one).
 * @param {Element} container
 * @param {{ slug: string, title: string }} album
 * @param {{ onSignUp?: (button: Element) => void, onError?: (message: string) => void, onDone?: (message: string) => void }} opts
 * @returns {() => void} detaches the buttons' listener
 */
export function mountCollectionButtons(container, album, opts) {
  container.innerHTML = ["owned", "wanted"]
    .map(
      (kind) =>
        `<button type="button" data-collection="${kind}" aria-pressed="false" class="${BUTTON} ${OFF}"><span data-icon aria-hidden="true">${
          COLLECTIONS[kind].icon
        }</span><span data-label>${COLLECTIONS[kind].button}</span></button>`
    )
    .join("");
  const sync = () => {
    const current = collectionKind(album.slug);
    container.querySelectorAll("[data-collection]").forEach((btn) => {
      const kind = btn.dataset.collection;
      const on = current === kind;
      btn.className = `${BUTTON} ${on ? ON : OFF}`;
      btn.setAttribute("aria-pressed", String(on));
      btn.querySelector("[data-label]").textContent = on ? COLLECTIONS[kind].on : COLLECTIONS[kind].button;
    });
  };
  container.querySelectorAll("[data-collection]").forEach((btn) =>
    btn.addEventListener("click", async (e) => {
      e.stopPropagation();
      await loadCollection();
      const kind = btn.dataset.collection;
      const next = collectionKind(album.slug) === kind ? null : kind;
      try {
        await setCollection(album.slug, next);
        if (state.guest && next) {
          showGuestNudge(container, { text: `Added to ${next === "owned" ? "Owned" : "your wish list"} in this browser.`, onSignUp: opts.onSignUp });
          return;
        }
        opts.onDone?.(next ? `${album.title} added to ${COLLECTIONS[next].title}` : `${album.title} removed from ${COLLECTIONS[kind].title}`);
      } catch (err) {
        opts.onError?.(err.message);
      }
    })
  );
  // A nudge left from the last album shown in this container.
  clearGuestNudge(container);
  sync();
  loadCollection();
  return onCollectionChange(sync);
}

// Server-rendered album page: <div data-collection-buttons data-slug="…" data-title="…">.
const slot = typeof document !== "undefined" ? document.querySelector("[data-collection-buttons][data-slug]") : null;
if (slot) {
  const album = { slug: slot.dataset.slug, title: slot.dataset.title || "This album" };
  mountCollectionButtons(slot, album, {
    onError: (message) => {
      let note = slot.nextElementSibling?.matches?.("[data-collection-error]") ? slot.nextElementSibling : null;
      if (!note) {
        note = document.createElement("p");
        note.dataset.collectionError = "";
        note.setAttribute("role", "alert");
        note.className = "mt-2 text-xs text-rose-300";
        slot.after(note);
      }
      note.textContent = message;
    },
  });
}
