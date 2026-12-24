/**
 * @fileoverview Album modal comments: the public thread (GET/POST
 * /api/albums/:slug/comments), report and delete actions, and the browser-only
 * private note left over from the old localStorage comments.
 *
 * Comment bodies are plain text and always rendered escaped; line breaks are
 * kept with white-space: pre-wrap. Without the API (e.g. a plain static
 * server) the section stays hidden.
 */

import { api, currentAccount, mountSignIn } from "./account.js";
import { escapeHtml, showToast } from "./ui.js";

/** Pre-accounts comments, kept only in this browser: { [albumSlug]: text }. */
const NOTES_KEY = "bordawax_comments";
const MAX_LENGTH = 1000;

const view = {
  section: document.getElementById("modalComments"),
  count: document.getElementById("modalCommentCount"),
  note: document.getElementById("modalPrivateNote"),
  composer: document.getElementById("modalCommentComposer"),
  list: document.getElementById("modalCommentList"),
  status: document.getElementById("modalCommentStatus"),
  more: document.getElementById("modalCommentMore"),
};

/** The open album's thread; `slug` guards against late responses for a previous album. */
const thread = { slug: null, comments: [], nextBefore: null };

const smallBtn = "rounded-lg px-2 py-1 text-[11px] font-semibold text-zinc-500 transition hover:bg-zinc-800 hover:text-white";

function readNotes() {
  try {
    return JSON.parse(localStorage.getItem(NOTES_KEY) || "{}") || {};
  } catch (_) {
    return {};
  }
}

function deleteNote(slug) {
  const notes = readNotes();
  delete notes[slug];
  try {
    localStorage.setItem(NOTES_KEY, JSON.stringify(notes));
  } catch (_) {}
}

/** Characters as the server counts them (code points). */
function charCount(text) {
  return [...text.trim()].length;
}

/** "just now", "5m ago", "3h ago", "2d ago", then a date. */
function relativeTime(ms) {
  const diff = Date.now() - ms;
  const min = Math.round(diff / 60000);
  if (min < 1) return "just now";
  if (min < 60) return `${min}m ago`;
  const hours = Math.round(min / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

function avatar(author) {
  return author.avatarUrl
    ? `<img src="${escapeHtml(author.avatarUrl)}" alt="" class="h-7 w-7 shrink-0 rounded-full object-cover" referrerpolicy="no-referrer" loading="lazy" />`
    : `<span class="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-zinc-700 text-[11px] font-bold text-zinc-100">${escapeHtml((author.name || "?").slice(0, 1).toUpperCase())}</span>`;
}

function commentItem(c, signedIn) {
  const action = c.mine
    ? `<button type="button" data-action="delete" class="${smallBtn} hover:text-rose-300">Delete</button>`
    : signedIn
      ? `<button type="button" data-action="report" class="${smallBtn}">Report</button>`
      : "";
  return `<li data-comment-id="${escapeHtml(c.id)}" class="flex gap-2.5">
    ${avatar(c.author)}
    <div class="min-w-0 flex-1">
      <div class="flex items-baseline justify-between gap-2">
        <span class="truncate text-xs"><span class="font-semibold text-zinc-100">${escapeHtml(c.author.name)}</span>
          <span class="text-zinc-500">&middot; <time datetime="${new Date(c.createdAt).toISOString()}" title="${escapeHtml(new Date(c.createdAt).toLocaleString())}">${escapeHtml(relativeTime(c.createdAt))}</time></span></span>
        ${action}
      </div>
      <p class="mt-0.5 whitespace-pre-wrap break-words text-sm text-zinc-200">${escapeHtml(c.body)}</p>
    </div>
  </li>`;
}

function setStatus(text) {
  view.status.textContent = text;
  view.status.classList.toggle("hidden", !text);
}

function renderList() {
  const signedIn = Boolean(currentAccount().user);
  view.list.innerHTML = thread.comments.map((c) => commentItem(c, signedIn)).join("");
  view.more.classList.toggle("hidden", !thread.nextBefore);
  view.count.textContent = thread.comments.length ? `· ${thread.comments.length}${thread.nextBefore ? "+" : ""}` : "";
  setStatus(thread.comments.length ? "" : "No comments yet.");
}

function renderComposer() {
  const { user } = currentAccount();
  if (!user) {
    view.composer.innerHTML = `<button type="button" data-action="sign-in" class="rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs font-semibold text-zinc-200 transition hover:border-zinc-600 hover:text-white">Sign in to comment</button>`;
    view.composer.querySelector("[data-action=sign-in]").addEventListener("click", () => {
      view.composer.innerHTML = `<div class="max-w-sm rounded-xl border border-zinc-800 bg-[#121216] p-3"></div>`;
      mountSignIn(view.composer.firstElementChild);
    });
    return;
  }
  view.composer.innerHTML = `<form data-composer>
    <label for="modalCommentBody" class="sr-only">Write a public comment</label>
    <textarea id="modalCommentBody" name="body" rows="3" maxlength="${MAX_LENGTH * 2}" placeholder="Share your thoughts on this album&hellip;" class="w-full resize-y rounded-xl border border-zinc-800 bg-[#09090b] px-3 py-2 text-sm text-zinc-100 placeholder-zinc-500 outline-none transition focus:border-zinc-600"></textarea>
    <div class="mt-1 flex items-center justify-between gap-2">
      <span class="text-[11px] text-zinc-500">Public, shown with your name &middot; <span data-count>0</span>/${MAX_LENGTH}</span>
      <button type="submit" class="rounded-xl bg-zinc-100 px-3 py-1.5 text-xs font-semibold text-zinc-950 transition hover:bg-white disabled:opacity-50" disabled>Post</button>
    </div>
  </form>`;
  const form = view.composer.querySelector("[data-composer]");
  const input = form.body;
  const counter = form.querySelector("[data-count]");
  const button = form.querySelector("button[type=submit]");
  const sync = () => {
    const n = charCount(input.value);
    counter.textContent = String(n);
    counter.classList.toggle("text-rose-300", n > MAX_LENGTH);
    button.disabled = n === 0 || n > MAX_LENGTH;
  };
  input.addEventListener("input", sync);
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const slug = thread.slug;
    button.disabled = true;
    try {
      const { comment } = await api(`/api/albums/${encodeURIComponent(slug)}/comments`, { method: "POST", body: { body: input.value } });
      if (thread.slug !== slug) return;
      // Publishing the private note replaces it.
      if (form.dataset.fromNote === "1") {
        deleteNote(slug);
        renderNote();
      }
      input.value = "";
      delete form.dataset.fromNote;
      thread.comments.unshift(comment);
      renderList();
      showToast("Comment posted");
    } catch (err) {
      showToast(err.message);
    } finally {
      sync();
    }
  });
}

/** The old browser-only comment for this album, if any, with Post publicly / Delete. */
function renderNote() {
  const text = readNotes()[thread.slug] || "";
  view.note.classList.toggle("hidden", !text.trim());
  if (!text.trim()) {
    view.note.innerHTML = "";
    return;
  }
  view.note.innerHTML = `<div class="rounded-xl border border-dashed border-zinc-700 bg-[#09090b] p-3">
    <div class="text-[11px] font-semibold text-zinc-400">Your private note (only you can see this)</div>
    <p class="mt-1 whitespace-pre-wrap break-words text-sm text-zinc-300">${escapeHtml(text)}</p>
    <div class="mt-2 flex gap-2">
      <button type="button" data-action="publish-note" class="rounded-lg border border-zinc-700 px-2.5 py-1 text-[11px] font-semibold text-zinc-200 transition hover:text-white">Post publicly</button>
      <button type="button" data-action="delete-note" class="${smallBtn} hover:text-rose-300">Delete</button>
    </div>
  </div>`;
  view.note.querySelector("[data-action=publish-note]").addEventListener("click", () => {
    const form = view.composer.querySelector("[data-composer]");
    if (!form) {
      showToast("Sign in to post your note publicly");
      view.composer.querySelector("[data-action=sign-in]")?.click();
      return;
    }
    // Prefill only: the user still reviews and presses Post.
    form.body.value = text.trim();
    form.dataset.fromNote = "1";
    form.body.dispatchEvent(new Event("input"));
    form.body.focus();
  });
  view.note.querySelector("[data-action=delete-note]").addEventListener("click", () => {
    if (!confirm("Delete your private note for this album?")) return;
    deleteNote(thread.slug);
    renderNote();
  });
}

async function fetchPage() {
  const slug = thread.slug;
  const q = thread.nextBefore ? `?before=${encodeURIComponent(thread.nextBefore)}` : "";
  const data = await api(`/api/albums/${encodeURIComponent(slug)}/comments${q}`);
  if (thread.slug !== slug) return false;
  thread.comments.push(...data.comments);
  thread.nextBefore = data.nextBefore;
  return true;
}

/**
 * Loads the comment thread for the album that just opened in the modal.
 * @param {{ slug: string }} album
 * @returns {Promise<void>}
 */
export async function loadModalComments(album) {
  thread.slug = album.slug;
  thread.comments = [];
  thread.nextBefore = null;
  view.list.innerHTML = "";
  view.more.classList.add("hidden");
  view.count.textContent = "";
  renderNote();
  const { available } = currentAccount();
  if (available) {
    renderComposer();
    setStatus("Loading comments…");
    view.section.classList.remove("hidden");
  }
  try {
    if (!(await fetchPage())) return;
  } catch (_) {
    if (thread.slug !== album.slug) return;
    // No API (static hosting) or an outage: keep any private note, hide the rest.
    view.composer.innerHTML = "";
    view.list.innerHTML = "";
    setStatus(available ? "Comments are unavailable right now." : "");
    view.section.classList.toggle("hidden", !available && view.note.classList.contains("hidden"));
    return;
  }
  if (!available) renderComposer();
  view.section.classList.remove("hidden");
  renderList();
}

/**
 * Binds list actions once. Call after initAccount so the signed-in state is known.
 * @param {{ getAlbum: () => ({ slug: string } | null) }} options
 * @returns {void}
 */
export function initComments({ getAlbum }) {
  view.more.addEventListener("click", async () => {
    view.more.disabled = true;
    try {
      if (await fetchPage()) renderList();
    } catch (err) {
      showToast(err.message);
    } finally {
      view.more.disabled = false;
    }
  });
  view.list.addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-action]");
    if (!btn) return;
    const id = btn.closest("[data-comment-id]").dataset.commentId;
    try {
      if (btn.dataset.action === "delete") {
        if (!confirm("Delete your comment?")) return;
        await api(`/api/comments/${encodeURIComponent(id)}`, { method: "DELETE" });
        thread.comments = thread.comments.filter((c) => c.id !== id);
        renderList();
        showToast("Comment deleted");
      } else if (btn.dataset.action === "report") {
        const reason = prompt("Report this comment to the moderators. Reason (optional):", "");
        if (reason === null) return;
        const r = await api(`/api/comments/${encodeURIComponent(id)}/report`, { method: "POST", body: { reason } });
        btn.textContent = "Reported";
        btn.disabled = true;
        showToast(r.alreadyReported ? "You've already reported this comment" : "Thanks, a moderator will take a look");
      }
    } catch (err) {
      showToast(err.message);
    }
  });
  // An album opened before accounts finished loading gets the composer now.
  const album = getAlbum();
  if (album) loadModalComments(album);
}
