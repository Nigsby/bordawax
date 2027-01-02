/**
 * @fileoverview "Beat the Intro", the daily quiz at /quiz (src/quiz.js picks the albums and
 * checks the answers). Each question plays an Apple Music preview from an album: the first
 * 5 seconds, then 10, then the whole 30-second clip; naming the album at each stage scores
 * 3, 2 or 1 point. Signed-in members' answers are recorded for their history, badges and the
 * leaderboards; guests' answers and streak are kept in this browser (localStorage).
 */

import { appleTracks, normTitle, titleKey } from "./apple-match.js";
import { carryOver } from "./guest.js";

const STAGES = [5, 10, 30]; // seconds of the clip heard at each stage
const POINTS = [3, 2, 1];
const MARKS = ["🟩", "🟨", "🟧"]; // shared result per question; ⬛ for a miss
const STORE = "bordawax_quiz_v1";

const root = document.getElementById("quiz");
// ?mode=hard: name the track (from four on the album) rather than the album.
const MODE = new URLSearchParams(location.search).get("mode") === "hard" ? "hard" : "normal";
const HARD = MODE === "hard";
const MODE_LABEL = HARD ? "Hard" : "Normal";
// ?date=YYYY-MM-DD: a past day's quiz from the archive, played for practice (nothing recorded).
const DATE = /^\d{4}-\d{2}-\d{2}$/.test(new URLSearchParams(location.search).get("date") || "") ? new URLSearchParams(location.search).get("date") : null;
const quizUrl = (mode, date) => {
  const q = new URLSearchParams();
  if (mode === "hard") q.set("mode", "hard");
  if (date) q.set("date", date);
  return `/quiz${q.size ? `?${q}` : ""}`;
};
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const panelCls = "rounded-2xl border border-zinc-800/80 bg-[#121216] p-5";

async function api(path, body) {
  const res = await fetch(path, {
    method: body ? "POST" : "GET",
    credentials: "same-origin",
    headers: body ? { "Content-Type": "application/json", Accept: "application/json" } : { Accept: "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error || `Request failed (${res.status})`);
  return data;
}

function readStore() {
  try {
    return JSON.parse(localStorage.getItem(STORE)) || {};
  } catch (_) {
    return {};
  }
}
function writeStore(data) {
  try {
    localStorage.setItem(STORE, JSON.stringify(data));
  } catch (_) {}
}

// Guests' answers per day and mode ("2027-01-02" for Normal, as before; "2027-01-02:hard").
const dayKey = (quiz) => (quiz.mode === "hard" ? `${quiz.date}:hard` : quiz.date);
// This browser keeps today's and the archive's days (11 in all); older ones are dropped.
const keptDays = (store, quiz) => {
  const oldest = new Date(Date.parse(`${quiz.today || quiz.date}T00:00:00Z`) - 10 * 86_400_000).toISOString().slice(0, 10);
  return Object.fromEntries(Object.entries(store.days || {}).filter(([k]) => k.slice(0, 10) >= oldest));
};
const dayBefore = (date) => new Date(Date.parse(`${date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
/** Questions that count each day (the rest of quiz.questions are reserves for unplayable clips). */
const countOf = (quiz) => quiz.count || quiz.questions.length;
/** The next question to try: the first not answered and not skipped in this browser. */
const nextIndex = (quiz, day) => quiz.questions.findIndex((_, i) => !day.answers.some((a) => a.question === i) && !(day.skipped || []).includes(i));
const totalOf = (answers) => answers.reduce((n, a) => n + (a?.points || 0), 0);

/** Guests: records a finished day in this browser and updates the streak. */
function finishGuestDay(store, quiz, total) {
  if (store.lastPlayed === quiz.date) return store;
  store.streak = store.lastPlayed === dayBefore(quiz.date) ? (store.streak || 0) + 1 : 1;
  store.bestStreak = Math.max(store.bestStreak || 0, store.streak);
  store.bestScore = Math.max(store.bestScore || 0, total);
  store.lastPlayed = quiz.date;
  store.played = (store.played || 0) + 1;
  return store;
}

const audio = new Audio();
audio.preload = "auto";
let stopTimer = null;

/** Plays the clip from the start for `seconds`, calling onEnd when it stops. */
function playFor(url, seconds, onTick, onEnd) {
  clearInterval(stopTimer);
  if (audio.src !== url) audio.src = url;
  audio.currentTime = 0;
  audio.play().catch(() => onEnd?.("blocked"));
  stopTimer = setInterval(() => {
    onTick?.(Math.min(audio.currentTime, seconds));
    if (audio.currentTime >= seconds || audio.ended) {
      audio.pause();
      clearInterval(stopTimer);
      onEnd?.();
    }
  }, 100);
}
function stopAudio() {
  clearInterval(stopTimer);
  audio.pause();
}

/** The preview to play for a question: the same track for everyone, chosen by trackSeed. */
async function clipFor(question) {
  const getJson = async (url) => {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`iTunes ${res.status}`);
    return res.json();
  };
  const all = (await appleTracks(question.appleId, getJson)).filter((t) => t.wrapperType === "track");
  if (HARD) {
    // Apple's track with the answer's title, wherever it sits on Apple's edition; failing that,
    // the one at the same position if its title is one of the options. Otherwise no fair clip.
    const byTitle = all.find((t) => t.previewUrl && titleKey(t.trackName) === question.trackKey);
    if (byTitle) return byTitle.previewUrl;
    const sorted = [...all].sort((a, b) => (a.discNumber || 1) - (b.discNumber || 1) || a.trackNumber - b.trackNumber);
    const t = sorted[question.trackIndex];
    const titles = question.options.map((o) => normTitle(o.title));
    return t?.previewUrl && titles.includes(normTitle(t.trackName)) ? t.previewUrl : null;
  }
  const tracks = all.filter((t) => t.previewUrl);
  if (!tracks.length) return null;
  return tracks[question.trackSeed % tracks.length].previewUrl;
}

function shareText(quiz, answers) {
  const marks = answers.map((a) => (a.points ? MARKS[POINTS.indexOf(a.points)] : "⬛")).join("");
  return `Bordawax Beat the Intro #${quiz.number}${HARD ? " (Hard)" : ""}: ${totalOf(answers)}/${countOf(quiz) * POINTS[0]}\n${marks}\nhttps://bordawax.com/quiz${HARD ? "?mode=hard" : ""}`;
}

function untilTomorrow() {
  const now = new Date();
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  const mins = Math.max(1, Math.round((next - now) / 60000));
  return mins >= 60 ? `${Math.floor(mins / 60)} h ${mins % 60} min` : `${mins} min`;
}

const stat = (label, value) =>
  `<div class="rounded-xl bg-zinc-900 p-2"><dt class="text-[10px] uppercase tracking-wider text-zinc-400">${label}</dt><dd class="text-lg font-black text-white">${value}</dd></div>`;

function leaderboardHtml(board) {
  const table = (rows, extra) =>
    rows.length
      ? `<ol class="mt-2 divide-y divide-zinc-800/70">${rows
          .map(
            (r) => `<li class="flex items-center gap-3 py-1.5 ${r.you ? "rounded-lg bg-[#d91c37]/15 px-2" : ""}">
              <span class="w-6 shrink-0 text-right font-mono text-xs text-zinc-400">${r.rank}</span>
              <span class="min-w-0 flex-1 truncate text-sm ${r.you ? "font-bold text-white" : "text-zinc-200"}">${esc(r.name)}${r.you ? " (you)" : ""}</span>
              <span class="shrink-0 text-[11px] text-zinc-400">${extra(r)}</span>
              <span class="w-10 shrink-0 text-right text-sm font-bold text-white">${r.points}</span>
            </li>`
          )
          .join("")}</ol>`
      : `<p class="mt-2 text-sm text-zinc-400">No scores yet. Be the first.</p>`;
  const place = (p, label) => (p && p.rank > 20 ? `<p class="mt-2 text-xs text-zinc-300">You're #${p.rank} of ${p.of} ${label}.</p>` : "");
  return `
    <div class="grid gap-3 sm:grid-cols-2">
      <section class="${panelCls}" aria-labelledby="boardToday">
        <h2 id="boardToday" class="text-sm font-bold text-white">Today's leaderboard <span class="font-normal text-zinc-400">${MODE_LABEL}</span></h2>
        ${table(board.daily, (r) => (r.answered < 5 ? `${r.answered}/5` : ""))}
        ${place(board.me?.daily, "today")}
      </section>
      <section class="${panelCls}" aria-labelledby="boardAll">
        <h2 id="boardAll" class="text-sm font-bold text-white">All-time leaderboard <span class="font-normal text-zinc-400">${MODE_LABEL}</span></h2>
        ${table(board.allTime, (r) => `${r.days} day${r.days === 1 ? "" : "s"}`)}
        ${place(board.me?.allTime, "all time")}
      </section>
    </div>`;
}

function badgesHtml(badges) {
  return `<section class="${panelCls}" aria-labelledby="badgesHeading">
    <h2 id="badgesHeading" class="text-sm font-bold text-white">Badges <span class="font-normal text-zinc-400">${badges.filter((b) => b.earned).length} of ${badges.length}</span></h2>
    <ul class="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">${badges
      .map(
        (b) => `<li class="rounded-xl border p-2.5 ${b.earned ? "border-amber-400/40 bg-amber-500/10" : "border-zinc-800 bg-zinc-900/60"}">
          <span class="block text-xs font-bold ${b.earned ? "text-amber-200" : "text-zinc-400"}">${b.earned ? "★" : "☆"} ${esc(b.name)}<span class="sr-only">${b.earned ? " (earned)" : " (not yet earned)"}</span></span>
          <span class="mt-0.5 block text-[11px] ${b.earned ? "text-zinc-200" : "text-zinc-400"}">${esc(b.text)}</span>
        </li>`
      )
      .join("")}</ul>
  </section>`;
}

function historyHtml(history) {
  if (!history?.length) return "";
  return `<section class="${panelCls}" aria-labelledby="historyHeading">
    <h2 id="historyHeading" class="text-sm font-bold text-white">Your scores</h2>
    <ol class="mt-2 flex flex-wrap gap-1.5">${history
      .slice(0, 30)
      .map(
        (d) => `<li class="rounded-lg bg-zinc-900 px-2 py-1 text-center" title="${esc(d.date)}${d.mode === "hard" ? " (Hard)" : ""}"><span class="block text-[10px] text-zinc-400">${esc(d.date.slice(5))}${d.mode === "hard" ? " H" : ""}</span><span class="block text-sm font-bold text-white">${d.points}</span></li>`
      )
      .join("")}</ol>
  </section>`;
}

async function renderResults(quiz, day, ctx) {
  document.body.classList.remove("quiz-playing");
  const total = totalOf(day.answers);
  const max = countOf(quiz) * POINTS[0];
  const rows = [...day.answers]
    .sort((a, b) => a.question - b.question)
    .map((a) => {
      const q = quiz.questions[a.question];
      const album = HARD ? q.album : q.options.find((o) => o.slug === a.answer) || q.options[0];
      const heading = HARD ? a.answer || "Track" : album.title;
      const sub = HARD ? `${album.title} · ${album.artist}` : album.artist;
      return `<li class="flex items-center gap-3 py-2">
        ${album.cover ? `<img src="${esc(album.cover)}" alt="" width="40" height="40" class="h-10 w-10 shrink-0 rounded-md object-cover" />` : ""}
        <span class="min-w-0 flex-1"><a href="/album/${encodeURIComponent(album.slug)}" class="block truncate text-sm font-semibold text-white hover:underline">${esc(heading)}</a>
        <span class="block truncate text-[11px] text-zinc-400">${esc(sub)}</span></span>
        <span class="shrink-0 text-sm font-bold ${a.points ? "text-emerald-300" : "text-zinc-400"}">${a.points ? `+${a.points}` : "missed"}</span>
      </li>`;
    })
    .join("");

  let stats;
  let extras = "";
  let savePrompt = "";
  if (ctx.practice) {
    stats = null;
    ctx.store.days = { ...keptDays(ctx.store, quiz), [dayKey(quiz)]: day };
    writeStore(ctx.store);
    extras = await archiveHtml(ctx);
  } else if (ctx.signedIn) {
    const [me, board] = await Promise.all([api("/api/quiz/me").catch(() => null), api(`/api/quiz/leaderboard?mode=${MODE}`).catch(() => null)]);
    stats = me || {};
    extras = `${board ? leaderboardHtml(board) : ""}${me ? badgesHtml(me.badges) + historyHtml(me.history) : ""}`;
  } else {
    stats = finishGuestDay(ctx.store, quiz, total);
    ctx.store.days = { ...keptDays(ctx.store, quiz), [dayKey(quiz)]: day };
    writeStore(ctx.store);
    // Shown under Share result (see below), on the first screen.
    savePrompt = await guestSaveHtml(total);
  }
  if (!ctx.practice) extras += await archiveHtml(ctx);

  root.innerHTML = `
    <div class="space-y-3">
      <div class="${panelCls}">
        <p class="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">${MODE_LABEL} quiz #${quiz.number} &middot; ${esc(quiz.date)}</p>
        <p class="mt-1 text-4xl font-black text-white">${total}<span class="text-xl text-zinc-400"> / ${max}</span></p>
        <p class="mt-1 text-sm text-zinc-300">${
          total === max ? "Perfect. Every intro, first time." : total >= max * 0.6 ? "Great ears." : `${total ? "Not bad." : "Tough one."} ${ctx.practice ? "Good practice for today's." : "Tomorrow's another five."}`
        }</p>
        ${
          stats
            ? `<dl class="mt-4 grid grid-cols-3 gap-2 text-center">
          ${stat("Streak", stats.streak || 1)}${stat("Best streak", stats.bestStreak || 1)}${stat("Best score", stats.bestScore || total)}
        </dl>`
            : `<p class="mt-2 text-xs text-zinc-400">Practice from the archive: this score doesn't count towards leaderboards, streaks or badges.</p>`
        }
        <div class="mt-4 flex flex-wrap items-center gap-2">
          <button type="button" id="quizShare" class="rounded-xl bg-[#d91c37] px-4 py-2.5 text-sm font-bold text-white transition hover:bg-[#c01831]">Share result</button>
          <a href="/" class="rounded-xl border border-zinc-700 px-4 py-2.5 text-sm font-semibold text-zinc-200 transition hover:text-white">Explore the Top 100</a>
        </div>
        ${savePrompt}
        <ol class="mt-4 divide-y divide-zinc-800/70">${rows}</ol>
        <p class="mt-3 text-xs text-zinc-400">${
          ctx.practice
            ? `<a href="${quizUrl(MODE)}" class="underline hover:text-white">Play today's ${MODE_LABEL} quiz</a> for the leaderboard.`
            : `Next quiz in ${untilTomorrow()}.${HARD ? "" : ` Fancy a challenge? <a href="/quiz?mode=hard" class="underline hover:text-white">Try today's Hard quiz</a>.`}`
        }</p>
      </div>
      ${extras}
    </div>`;
  document.getElementById("quizShare").addEventListener("click", async (e) => {
    const text = shareText(quiz, day.answers);
    try {
      if (navigator.share) await navigator.share({ text });
      else {
        await navigator.clipboard.writeText(text);
        e.target.textContent = "Copied!";
      }
    } catch (_) {}
  });
}

async function submit(quiz, i, pick, stage) {
  return api("/api/quiz/answer", { date: quiz.date, mode: MODE, question: i, pick, stage });
}

async function renderQuestion(quiz, day, ctx) {
  const i = nextIndex(quiz, day);
  // Done after five answers, or (rarely) when every reserve was unplayable too.
  if (day.answers.length >= countOf(quiz) || i < 0) return renderResults(quiz, day, ctx);
  const q = quiz.questions[i];
  const position = day.answers.length + 1;
  const saveGuest = () => {
    if (ctx.signedIn && !ctx.practice) return;
    ctx.store.days = { ...keptDays(ctx.store, quiz), [dayKey(quiz)]: day };
    writeStore(ctx.store);
  };
  root.innerHTML = `<p class="text-sm text-zinc-400">Loading question ${position}&hellip;</p>`;
  let clip = null;
  try {
    clip = await clipFor(q);
  } catch (_) {}
  if (!clip) {
    // No playable clip (no Apple preview, or Apple's edition lacks the track): move on to the
    // next reserve question without recording anything.
    day.skipped = [...(day.skipped || []), i];
    saveGuest();
    return renderQuestion(quiz, day, ctx);
  }

  let stage = 0;
  document.body.classList.add("quiz-playing");
  root.innerHTML = `
    <div class="${panelCls} max-sm:p-4">
      <div class="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
        <span>Question ${position} of ${countOf(quiz)}</span>
        <span>Score ${totalOf(day.answers)}</span>
      </div>
      <!-- The clip and its controls; after answering, the result and Next take their place. -->
      <div id="quizPlayer" class="mt-3 min-h-[5.5rem]">
      <div class="flex items-center gap-3">
        <button type="button" id="quizPlay" class="inline-flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-[#d91c37] text-white transition hover:bg-[#c01831]" aria-label="Play the clip">
          <svg viewBox="0 0 16 16" width="20" height="20" fill="currentColor" aria-hidden="true"><path d="M4 2.5v11l9-5.5z"/></svg>
        </button>
        <div class="min-w-0 flex-1">
          <p id="quizStage" class="text-sm font-semibold text-white"></p>
          <div class="mt-2 h-1.5 overflow-hidden rounded-full bg-zinc-800"><div id="quizBar" class="h-full bg-[#fa2d48]" style="width:0%"></div></div>
        </div>
      </div>
      <button type="button" id="quizMore" class="mt-2.5 text-xs font-semibold text-zinc-300 underline-offset-2 hover:text-white hover:underline"></button>
      </div>
      ${
        HARD
          ? `<div class="mt-3 flex items-center gap-3">
              ${q.album.cover ? `<img src="${esc(q.album.cover)}" alt="" width="48" height="48" class="h-12 w-12 shrink-0 rounded-lg object-cover" />` : ""}
              <p class="min-w-0 text-sm text-zinc-300">From <span class="font-semibold text-white">${esc(q.album.title)}</span> by ${esc(q.album.artist)}${q.album.year ? ` (${q.album.year})` : ""}</p>
            </div>
            <p class="mt-2.5 text-sm font-semibold text-white" id="quizAsk">Which track is this?</p>`
          : `<p class="mt-3 text-sm font-semibold text-white" id="quizAsk">Which album is this?</p>`
      }
      <div class="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2" role="group" aria-labelledby="quizAsk">
        ${q.options
          .map((o) =>
            HARD
              ? `<button type="button" data-pick="${esc(o.title)}" class="quiz-option flex min-h-[3rem] items-center rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-2 text-left transition hover:border-zinc-600 disabled:cursor-default">
              <span class="min-w-0 truncate text-sm font-semibold text-white">${esc(o.title)}</span>
            </button>`
              : `<button type="button" data-pick="${esc(o.slug)}" class="quiz-option flex min-h-[3rem] items-center gap-3 rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-2 text-left transition hover:border-zinc-600 disabled:cursor-default">
              <span class="min-w-0"><span class="block truncate text-sm font-semibold text-white">${esc(o.title)}</span><span class="block truncate text-[11px] text-zinc-400">${esc(o.artist)}${o.year ? ` &middot; ${o.year}` : ""}</span></span>
            </button>`
          )
          .join("")}
      </div>
      <div id="quizAfter" class="mt-3 empty:hidden"></div>
    </div>`;

  const playBtn = document.getElementById("quizPlay");
  const moreBtn = document.getElementById("quizMore");
  const stageText = document.getElementById("quizStage");
  const bar = document.getElementById("quizBar");
  const showStage = () => {
    stageText.textContent = `${STAGES[stage]} seconds · worth ${POINTS[stage]} point${POINTS[stage] === 1 ? "" : "s"}`;
    moreBtn.textContent = stage < STAGES.length - 1 ? `Need more? Hear ${STAGES[stage + 1]} seconds (worth ${POINTS[stage + 1]})` : "";
    moreBtn.hidden = stage >= STAGES.length - 1;
  };
  const play = () =>
    playFor(
      clip,
      STAGES[stage],
      (t) => (bar.style.width = `${(t / STAGES[STAGES.length - 1]) * 100}%`),
      (why) => why === "blocked" && (stageText.textContent = "Press play to hear the clip")
    );
  showStage();
  playBtn.addEventListener("click", play);
  moreBtn.addEventListener("click", () => {
    if (stage < STAGES.length - 1) stage++;
    showStage();
    play();
  });

  root.querySelectorAll(".quiz-option").forEach((btn) =>
    btn.addEventListener("click", async () => {
      stopAudio();
      root.querySelectorAll(".quiz-option").forEach((b) => (b.disabled = true));
      playBtn.disabled = moreBtn.disabled = true;
      const after = document.getElementById("quizAfter");
      let result;
      try {
        result = await submit(quiz, i, btn.dataset.pick, stage);
      } catch (err) {
        after.innerHTML = `<p class="text-sm text-rose-300" role="alert">${esc(err.message)}</p>`;
        if (/ended/.test(err.message)) return;
        root.querySelectorAll(".quiz-option").forEach((b) => (b.disabled = false));
        playBtn.disabled = moreBtn.disabled = false;
        return;
      }
      root.querySelectorAll(".quiz-option").forEach((b) => {
        // Swap the grey border and fill for green (the answer) or red (a wrong pick): both can't stay,
        // as the grey ones would win.
        const mark = b.dataset.pick === result.answer ? ["border-emerald-400", "bg-emerald-500/15"] : b === btn ? ["border-rose-400", "bg-rose-500/15"] : null;
        if (mark) {
          b.classList.remove("border-zinc-800", "bg-zinc-900", "hover:border-zinc-600");
          b.classList.add(...mark);
        }
      });
      day.answers.push({ question: i, picked: btn.dataset.pick, points: result.points, answer: result.answer });
      saveGuest();
      const answer = HARD ? { slug: q.album.slug, title: result.answer } : q.options.find((o) => o.slug === result.answer);
      const last = day.answers.length >= countOf(quiz);
      document.getElementById("quizPlayer").innerHTML = `
        <div class="flex min-h-[5.5rem] flex-wrap items-center justify-between gap-3 rounded-xl border px-3.5 py-3 ${
          result.correct ? "border-emerald-400/40 bg-emerald-500/10" : "border-rose-400/40 bg-rose-500/10"
        }">
        <p class="min-w-0 flex-1 text-sm font-semibold ${result.correct ? "text-emerald-300" : "text-rose-300"}" role="status">${
          result.correct
            ? `Correct! +${result.points}`
            : HARD
              ? `Not quite. It was &ldquo;${esc(answer.title)}&rdquo;.`
              : `Not quite. It was <a href="/album/${encodeURIComponent(answer.slug)}" class="underline">${esc(answer.title)}</a>.`
        }</p>
        <button type="button" id="quizNext" class="shrink-0 rounded-xl bg-zinc-100 px-4 py-2.5 text-sm font-bold text-zinc-950 transition hover:bg-white">${last ? "See your score" : "Next question"}</button>
        </div>`;
      const next = document.getElementById("quizNext");
      next.focus({ preventScroll: true });
      next.addEventListener("click", () => renderQuestion(quiz, day, ctx));
    })
  );
  playBtn.focus();
}

/**
 * Guests' results: save today's score. It moves to the account on signing up (js/guest.js),
 * so say where it would put them on today's leaderboard.
 */
async function guestSaveHtml(total) {
  const board = await api(`/api/quiz/leaderboard?mode=${MODE}`).catch(() => null);
  const daily = board?.daily || [];
  const rank = daily.filter((r) => r.points > total).length + 1;
  const ordinal = (n) => {
    const teen = n % 100 >= 11 && n % 100 <= 13;
    return `${n}${teen ? "th" : { 1: "st", 2: "nd", 3: "rd" }[n % 10] || "th"}`;
  };
  // The board lists the top players only, so past its end we can't say exactly where.
  const where = !daily.length
    ? " Nobody's on today's leaderboard yet, so you'd be top."
    : rank <= daily.length
      ? ` That would put you <strong class="text-white">${ordinal(rank)}</strong> on today's leaderboard.`
      : "";
  return `<section class="mt-4 rounded-xl border border-emerald-400/30 bg-emerald-500/10 p-4">
    <h2 class="text-sm font-bold text-white">Save your ${total} point${total === 1 ? "" : "s"}</h2>
    <p class="mt-1 text-sm text-zinc-300">Sign up free and today's score comes with you.${where} Members also keep their history and streaks, and earn badges.</p>
    <a href="/#/sign-in/quiz" class="mt-3 inline-block rounded-xl bg-zinc-100 px-4 py-2.5 text-sm font-bold text-zinc-950 transition hover:bg-white">Sign up with Google or GitHub</a>
    <p class="mt-2 text-xs text-zinc-400">Or use email. Already a member? The same button signs you in.</p>
  </section>`;
}

/** "Missed a day?": the archive's quizzes, with this browser's scores for ones already played. */
async function archiveHtml(ctx) {
  let days = [];
  try {
    days = (await api("/api/quiz/archive")).days;
  } catch (_) {}
  if (!days.length) return "";
  const played = (date, mode) => ctx.store.days?.[mode === "hard" ? `${date}:hard` : date];
  const link = (date, mode) => {
    const d = played(date, mode);
    const done = d && d.answers?.length >= 5;
    const current = DATE === date && MODE === mode;
    return `<a href="${quizUrl(mode, date)}" ${current ? 'aria-current="page"' : ""} class="rounded-lg border px-2.5 py-1 text-xs font-semibold transition ${
      current ? "border-zinc-300 bg-zinc-100 text-zinc-950" : "border-zinc-800 text-zinc-200 hover:border-zinc-600 hover:text-white"
    }">${mode === "hard" ? "Hard" : "Normal"}${done ? ` <span aria-hidden="true">✓</span> ${totalOf(d.answers)}<span class="sr-only"> points, played</span>` : ""}</a>`;
  };
  const label = (date) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
  return `<details class="${panelCls} group py-3 sm:py-3">
    <summary class="flex cursor-pointer list-none items-center justify-between gap-3 text-sm font-bold text-white [&::-webkit-details-marker]:hidden">
      <h2 id="archiveHeading" class="text-sm font-bold">Missed a day? <span class="font-normal text-zinc-400">Play the last ${days.length === 1 ? "day" : `${days.length} days`} for practice</span></h2>
      <svg class="h-4 w-4 shrink-0 text-zinc-400 transition-transform group-open:rotate-180" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"></polyline></svg>
    </summary>
    <p class="mt-2 text-xs text-zinc-400">Archive quizzes don't count towards leaderboards, streaks or badges.</p>
    <ul class="mt-2 divide-y divide-zinc-800/70">${days
      .map(
        (d) => `<li class="flex flex-wrap items-center justify-between gap-2 py-2">
          <span class="text-sm text-zinc-200">#${d.number} <span class="text-zinc-400">&middot; ${esc(label(d.date))}</span></span>
          <span class="flex gap-1.5">${link(d.date, "normal")}${link(d.date, "hard")}</span>
        </li>`
      )
      .join("")}</ul>
  </details>`;
}

/** Normal / Hard tabs above the quiz. */
function modeTabs() {
  const tab = (mode, label, hint) =>
    `<a href="${quizUrl(mode, DATE)}" ${mode === MODE ? 'aria-current="page"' : ""} class="flex-1 whitespace-nowrap rounded-lg px-2 py-1.5 text-center text-xs font-semibold transition sm:text-sm ${
      mode === MODE ? "bg-zinc-100 text-zinc-950" : "text-zinc-300 hover:bg-zinc-800 hover:text-white"
    }">${label}<span class="font-normal ${mode === MODE ? "text-zinc-700" : "text-zinc-400"}"> &middot; ${hint}</span></a>`;
  return `<nav aria-label="Quiz mode" class="mb-3 mt-4 flex gap-1 rounded-xl border border-zinc-800 bg-[#121216] p-1">
    ${tab("normal", "Normal", "Name the album")}${tab("hard", "Hard", "Name the track")}
  </nav>`;
}

async function start() {
  root.insertAdjacentHTML("beforebegin", modeTabs());
  let quiz;
  // Just signed in: today's guest answers are recorded first, so the quiz opens with them.
  await carryOver();
  try {
    quiz = await api(`/api/quiz?mode=${MODE}${DATE ? `&date=${DATE}` : ""}`);
  } catch (err) {
    root.innerHTML = `<p class="text-sm text-rose-300">${esc(DATE ? err.message : "Today's quiz couldn't load. Try again in a moment.")}</p>
      ${DATE ? `<p class="mt-2 text-sm"><a href="${quizUrl(MODE)}" class="underline">Play today's quiz</a></p>` : ""}`;
    return;
  }
  const store = readStore();
  const ctx = { signedIn: Boolean(quiz.signedIn), practice: Boolean(quiz.archive), store };
  // Members carry on from their recorded answers (any device); guests, and everyone's
  // practice games, from this browser.
  const day = ctx.signedIn && !ctx.practice
    ? { answers: (quiz.mine || []).map((a) => ({ question: a.question, picked: a.picked, points: a.points, answer: a.answer })) }
    : store.days?.[dayKey(quiz)] || { answers: [] };
  // Guests' answers saved before reserve questions existed are in question order.
  day.answers.forEach((a, n) => (a.question ??= n));
  if (day.answers.length >= countOf(quiz)) return renderResults(quiz, day, ctx);
  if (day.answers.length) return renderQuestion(quiz, day, ctx);
  const streakNote = !ctx.signedIn && !ctx.practice && store.streak && store.lastPlayed === dayBefore(quiz.date) ? ` You're on a ${store.streak}-day streak.` : "";
  root.innerHTML = `
    <div class="${panelCls}">
      <p class="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">${ctx.practice ? "Archive &middot; " : ""}${MODE_LABEL} quiz #${quiz.number} &middot; ${esc(quiz.date)}</p>
      ${ctx.practice ? `<p class="mt-2 rounded-lg bg-zinc-900 px-3 py-2 text-xs text-zinc-300">Practice: this quiz is from the archive, so it doesn't count towards leaderboards, streaks or badges.</p>` : ""}
      <p class="mt-2 text-sm text-zinc-300">${
        HARD ? `${countOf(quiz)} albums. You'll see each album; name the track from four on it.` : `${countOf(quiz)} albums. Name each one from its intro.`
      } Turn your sound on.${streakNote}</p>
      ${ctx.signedIn || ctx.practice ? "" : `<p class="mt-1 text-xs text-zinc-400"><a href="/#/sign-in/quiz" class="underline hover:text-white">Sign in</a> first to save your score and join the leaderboard.</p>`}
      <button type="button" id="quizStart" class="mt-4 rounded-xl bg-[#d91c37] px-5 py-3 text-sm font-bold text-white transition hover:bg-[#c01831]">${ctx.practice ? "Start this quiz" : "Start today's quiz"}</button>
    </div>
    <div class="mt-3">${await archiveHtml(ctx)}</div>`;
  document.getElementById("quizStart").addEventListener("click", () => renderQuestion(quiz, day, ctx));
}

if (root) start();
