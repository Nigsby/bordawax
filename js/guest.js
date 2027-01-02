/**
 * @fileoverview What a guest has saved in this browser, and moving it into their account once
 * they sign in: My List (js/ui.js), Own it / Want it (js/collection.js) and today's quiz scores
 * (js/quiz.js). Also the "sign up to keep it" nudge shown after a guest saves something.
 *
 * Only today's quiz answers move across: the server checks each one again and records it, as if
 * it had been played signed in. Past days stay practice (the server doesn't record them), so a
 * guest can't add old games to a streak.
 */

export const LIST_KEY = "bordawax_my_list";
export const COLLECTION_KEY = "bordawax_collection_v1";
export const QUIZ_KEY = "bordawax_quiz_v1";
const POINTS = [3, 2, 1]; // quiz points for naming it at each clip stage (src/quiz.js STAGE_POINTS)

export function readJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) ?? fallback : fallback;
  } catch (_) {
    return fallback;
  }
}
export function writeJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (_) {}
}

/** Today's quiz date: a UTC day, as the server counts it (src/quiz.js quizDate). */
export const quizToday = (now = Date.now()) => new Date(now).toISOString().slice(0, 10);

/**
 * Today's guest quiz answers, ready to send to POST /api/quiz/answer: [{ key, date, mode, answers }].
 * The stage comes back from the points (a miss scores 0 at any stage, so stage 0 will do).
 * @param {object} store the quiz's localStorage object ({ days: { "2027-01-02": {answers}, "2027-01-02:hard": … } })
 * @param {string} today
 */
export function quizDaysToCarry(store, today) {
  return Object.entries(store?.days || {})
    .filter(([key]) => key === today || key === `${today}:hard`)
    .map(([key, day]) => ({
      key,
      date: today,
      mode: key.endsWith(":hard") ? "hard" : "normal",
      answers: (day?.answers || [])
        .filter((a) => Number.isInteger(a?.question))
        .map((a) => ({ question: a.question, pick: a.picked ?? null, stage: Math.max(0, POINTS.indexOf(a.points)) })),
    }))
    .filter((d) => d.answers.length);
}

/** What this browser holds for a guest: { albums, owned, wanted, quizPoints }. */
export function guestSummary() {
  const list = readJson(LIST_KEY, []);
  const collection = readJson(COLLECTION_KEY, {});
  const quiz = readJson(QUIZ_KEY, {});
  const today = quizToday();
  const quizPoints = Object.entries(quiz.days || {})
    .filter(([key]) => key === today || key === `${today}:hard`)
    .reduce((n, [, day]) => n + (day?.answers || []).reduce((m, a) => m + (a?.points || 0), 0), 0);
  const played = quizDaysToCarry(quiz, today).length > 0;
  return {
    albums: Array.isArray(list) ? list.length : 0,
    owned: (collection.owned || []).length,
    wanted: (collection.wanted || []).length,
    quizPoints,
    played,
  };
}

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** "your 12 albums, 3 owned and today's quiz score", or "" when there's nothing to keep. */
export function guestSummaryText(s = guestSummary()) {
  const parts = [];
  if (s.albums) parts.push(`your ${plural(s.albums, "album")} in My List`);
  if (s.owned) parts.push(`${s.owned} owned`);
  if (s.wanted) parts.push(`${s.wanted} on your wish list`);
  if (s.played) parts.push(`today's quiz score (${s.quizPoints})`);
  if (!parts.length) return "";
  return parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

async function call(method, path, body) {
  const res = await fetch(path, {
    method,
    credentials: "same-origin",
    headers: { Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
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

let carrying = null;

/**
 * Moves this browser's guest data into the signed-in account, then clears it here. Safe to call
 * from several scripts on one page (they share the run) and on every page load (nothing left
 * to move is a quick no-op). Resolves to what moved ({ albums, owned, wanted, quizPoints }), or
 * null when signed out or there was nothing.
 * @returns {Promise<object|null>}
 */
export function carryOver() {
  carrying ||= (async () => {
    const summary = guestSummary();
    if (!summary.albums && !summary.owned && !summary.wanted && !summary.played) return null;
    const me = await call("GET", "/api/me").catch(() => null);
    if (!me?.user) return null;
    const moved = { albums: 0, owned: 0, wanted: 0, quizPoints: 0 };

    // Own it / Want it. An album already in the account's collection keeps its account setting.
    const collection = readJson(COLLECTION_KEY, {});
    if ((collection.owned || []).length || (collection.wanted || []).length) {
      const have = await call("GET", "/api/collection").catch(() => ({ owned: [], wanted: [] }));
      const taken = new Set([...(have.owned || []), ...(have.wanted || [])].map((x) => x.album));
      for (const kind of ["owned", "wanted"]) {
        for (const { album } of collection[kind] || []) {
          if (taken.has(album)) continue;
          try {
            await call("PUT", `/api/collection/${encodeURIComponent(album)}`, { kind });
            moved[kind]++;
          } catch (_) {}
        }
      }
      localStorage.removeItem(COLLECTION_KEY);
    }

    // My List becomes a list called "My List" on the account.
    const list = readJson(LIST_KEY, []);
    if (Array.isArray(list) && list.length) {
      try {
        const { list: created } = await call("POST", "/api/lists", { title: "My List" });
        const items = list.slice(0, 100).map((album) => ({ album }));
        await call("PUT", `/api/lists/${encodeURIComponent(created.id)}/items`, { items });
        moved.albums = items.length;
        localStorage.removeItem(LIST_KEY);
      } catch (_) {
        // Left in place: My Lists offers to import it (js/account.js).
      }
    }

    // Today's quiz: each answer is checked and recorded by the server, first answer wins.
    const quiz = readJson(QUIZ_KEY, {});
    const days = quizDaysToCarry(quiz, quizToday());
    for (const day of days) {
      for (const a of day.answers) {
        try {
          const r = await call("POST", "/api/quiz/answer", { date: day.date, mode: day.mode, ...a });
          if (r.recorded) moved.quizPoints += r.points || 0;
        } catch (_) {
          // 409: the account already finished today's quiz; its own answers stand.
        }
      }
      delete quiz.days[day.key];
    }
    if (days.length) writeJson(QUIZ_KEY, quiz);

    const any = moved.albums || moved.owned || moved.wanted || days.length;
    if (any) window.dispatchEvent(new CustomEvent("bordawax:carried", { detail: moved }));
    return any ? { ...moved, played: days.length > 0 } : null;
  })().catch(() => null);
  // Nothing moved (or signed out): a later sign-in on this page can try again.
  const run = carrying;
  run.then((moved) => !moved && carrying === run && (carrying = null));
  return run;
}

/** "Saved to your account: 12 albums, 3 owned and 9 quiz points." */
export function carriedText(moved) {
  const parts = [];
  if (moved.albums) parts.push(`${plural(moved.albums, "album")} in My List`);
  if (moved.owned) parts.push(`${moved.owned} owned`);
  if (moved.wanted) parts.push(`${moved.wanted} on your wish list`);
  if (moved.played) parts.push(`today's quiz (${plural(moved.quizPoints, "point")})`);
  return `Saved to your account: ${parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`}.`;
}

/** A small notice at the foot of the screen, for pages without the homepage's toast. */
export function notify(text) {
  let el = document.getElementById("guestNotice");
  if (!el) {
    el = document.createElement("div");
    el.id = "guestNotice";
    el.setAttribute("role", "status");
    el.className =
      "fixed bottom-5 left-1/2 z-[70] max-w-[min(92vw,28rem)] -translate-x-1/2 rounded-xl border border-emerald-400/40 bg-[#10231b] px-4 py-3 text-sm font-semibold text-emerald-100 shadow-2xl";
    document.body.appendChild(el);
  }
  el.textContent = text;
  clearTimeout(el._timer);
  el._timer = setTimeout(() => el.remove(), 6000);
}

/** Removes a nudge left under `anchor` (or its row) from an earlier album. */
export function clearGuestNudge(anchor) {
  anchor = anchor.closest("[data-nudge-row]") || anchor;
  if (anchor.nextElementSibling?.matches?.("[data-guest-nudge]")) anchor.nextElementSibling.remove();
}

/**
 * After a guest saves something: "Saved in this browser. Sign up free to keep it on every device."
 * Shown once per anchor, right after it. `onSignUp` opens a sign-in dialog if the page has one;
 * otherwise the link goes to the homepage's sign-in view and back to this page.
 * @param {Element} anchor
 * @param {{ text?: string, onSignUp?: () => void }} [opts]
 */
export function showGuestNudge(anchor, { text = "Saved in this browser.", onSignUp } = {}) {
  // Buttons in a row of buttons ([data-nudge-row]): the note goes under the row.
  anchor = anchor.closest("[data-nudge-row]") || anchor;
  let note = anchor.nextElementSibling?.matches?.("[data-guest-nudge]") ? anchor.nextElementSibling : null;
  if (!note) {
    note = document.createElement("p");
    note.dataset.guestNudge = "";
    note.className = "guest-nudge";
    anchor.after(note);
  }
  const here = `${location.pathname}${location.search}`;
  note.innerHTML = `<span data-text></span> <a href="/#/sign-in/next/${encodeURIComponent(here)}">Sign up free</a> to keep it on every device.`;
  note.querySelector("[data-text]").textContent = text;
  if (onSignUp) {
    note.querySelector("a").addEventListener("click", (e) => {
      e.preventDefault();
      onSignUp(e.currentTarget);
    });
  }
}
