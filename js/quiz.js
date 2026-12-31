/**
 * @fileoverview "Beat the Intro", the daily quiz at /quiz (src/quiz.js picks the albums and
 * checks the answers). Each question plays an Apple Music preview from an album: the first
 * 5 seconds, then 10, then the whole 30-second clip; naming the album at each stage scores
 * 3, 2 or 1 point. Signed-in members' answers are recorded for their history, badges and the
 * leaderboards; guests' answers and streak are kept in this browser (localStorage).
 */

import { appleTracks } from "./apple-match.js";

const STAGES = [5, 10, 30]; // seconds of the clip heard at each stage
const POINTS = [3, 2, 1];
const MARKS = ["🟩", "🟨", "🟧"]; // shared result per question; ⬛ for a miss
const STORE = "bordawax_quiz_v1";

const root = document.getElementById("quiz");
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

const dayBefore = (date) => new Date(Date.parse(`${date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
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
  const tracks = (await appleTracks(question.appleId, getJson)).filter((t) => t.wrapperType === "track" && t.previewUrl);
  if (!tracks.length) return null;
  return tracks[question.trackSeed % tracks.length].previewUrl;
}

function shareText(quiz, answers) {
  const marks = answers.map((a) => (a.points ? MARKS[POINTS.indexOf(a.points)] : "⬛")).join("");
  return `Bordawax Beat the Intro #${quiz.number}: ${totalOf(answers)}/${quiz.questions.length * POINTS[0]}\n${marks}\nhttps://bordawax.com/quiz`;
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
        <h2 id="boardToday" class="text-sm font-bold text-white">Today's leaderboard</h2>
        ${table(board.daily, (r) => (r.answered < 5 ? `${r.answered}/5` : ""))}
        ${place(board.me?.daily, "today")}
      </section>
      <section class="${panelCls}" aria-labelledby="boardAll">
        <h2 id="boardAll" class="text-sm font-bold text-white">All-time leaderboard</h2>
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
        (d) => `<li class="rounded-lg bg-zinc-900 px-2 py-1 text-center" title="${esc(d.date)}"><span class="block text-[10px] text-zinc-400">${esc(d.date.slice(5))}</span><span class="block text-sm font-bold text-white">${d.points}</span></li>`
      )
      .join("")}</ol>
  </section>`;
}

async function renderResults(quiz, day, ctx) {
  const total = totalOf(day.answers);
  const max = quiz.questions.length * POINTS[0];
  const rows = quiz.questions
    .map((q, i) => {
      const a = day.answers[i];
      const right = q.options.find((o) => o.slug === a.answer) || q.options[0];
      return `<li class="flex items-center gap-3 py-2">
        ${right.cover ? `<img src="${esc(right.cover)}" alt="" width="40" height="40" class="h-10 w-10 shrink-0 rounded-md object-cover" />` : ""}
        <span class="min-w-0 flex-1"><a href="/album/${encodeURIComponent(right.slug)}" class="block truncate text-sm font-semibold text-white hover:underline">${esc(right.title)}</a>
        <span class="block truncate text-[11px] text-zinc-400">${esc(right.artist)}</span></span>
        <span class="shrink-0 text-sm font-bold ${a.points ? "text-emerald-300" : "text-zinc-400"}">${a.points ? `+${a.points}` : a.skipped ? "no clip" : "missed"}</span>
      </li>`;
    })
    .join("");

  let stats;
  let extras = "";
  if (ctx.signedIn) {
    const [me, board] = await Promise.all([api("/api/quiz/me").catch(() => null), api("/api/quiz/leaderboard").catch(() => null)]);
    stats = me || {};
    extras = `${board ? leaderboardHtml(board) : ""}${me ? badgesHtml(me.badges) + historyHtml(me.history) : ""}`;
  } else {
    stats = finishGuestDay(ctx.store, quiz, total);
    ctx.store.days = { [quiz.date]: day };
    writeStore(ctx.store);
    extras = `<section class="${panelCls}">
      <h2 class="text-sm font-bold text-white">Join the leaderboard</h2>
      <p class="mt-1 text-sm text-zinc-300">Sign in to keep your score history, earn badges and see where you rank today and all time.</p>
      <a href="/#/sign-in/quiz" class="mt-3 inline-block rounded-xl bg-zinc-100 px-4 py-2.5 text-sm font-bold text-zinc-950 transition hover:bg-white">Sign in or create an account</a>
    </section>`;
  }

  root.innerHTML = `
    <div class="space-y-3">
      <div class="${panelCls}">
        <p class="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">Quiz #${quiz.number} &middot; ${esc(quiz.date)}</p>
        <p class="mt-1 text-4xl font-black text-white">${total}<span class="text-xl text-zinc-400"> / ${max}</span></p>
        <p class="mt-1 text-sm text-zinc-300">${total === max ? "Perfect. Every intro, first time." : total >= max * 0.6 ? "Great ears." : total ? "Not bad. Tomorrow's another five." : "Tough one. Tomorrow's another five."}</p>
        <dl class="mt-4 grid grid-cols-3 gap-2 text-center">
          ${stat("Streak", stats.streak || 1)}${stat("Best streak", stats.bestStreak || 1)}${stat("Best score", stats.bestScore || total)}
        </dl>
        <ol class="mt-4 divide-y divide-zinc-800/70">${rows}</ol>
        <div class="mt-4 flex flex-wrap items-center gap-2">
          <button type="button" id="quizShare" class="rounded-xl bg-[#d91c37] px-4 py-2.5 text-sm font-bold text-white transition hover:bg-[#c01831]">Share result</button>
          <a href="/" class="rounded-xl border border-zinc-700 px-4 py-2.5 text-sm font-semibold text-zinc-200 transition hover:text-white">Explore the Top 100</a>
        </div>
        <p class="mt-3 text-xs text-zinc-400">Next quiz in ${untilTomorrow()}.</p>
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
  return api("/api/quiz/answer", { date: quiz.date, question: i, pick, stage });
}

async function renderQuestion(quiz, day, ctx) {
  const i = day.answers.length;
  if (i >= quiz.questions.length) return renderResults(quiz, day, ctx);
  const q = quiz.questions[i];
  const saveGuest = () => {
    if (ctx.signedIn) return;
    ctx.store.days = { [quiz.date]: day };
    writeStore(ctx.store);
  };
  root.innerHTML = `<p class="text-sm text-zinc-400">Loading question ${i + 1}&hellip;</p>`;
  let clip = null;
  try {
    clip = await clipFor(q);
  } catch (_) {}
  if (!clip) {
    // No preview from Apple right now: the question is skipped (it scores nothing, and says so).
    const result = await submit(quiz, i, null, 2).catch(() => ({ answer: null, points: 0 }));
    day.answers.push({ picked: null, points: 0, answer: result.answer, skipped: true });
    saveGuest();
    return renderQuestion(quiz, day, ctx);
  }

  let stage = 0;
  root.innerHTML = `
    <div class="${panelCls}">
      <div class="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
        <span>Question ${i + 1} of ${quiz.questions.length}</span>
        <span>Score ${totalOf(day.answers)}</span>
      </div>
      <div class="mt-4 flex items-center gap-3">
        <button type="button" id="quizPlay" class="inline-flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-[#d91c37] text-white transition hover:bg-[#c01831]" aria-label="Play the clip">
          <svg viewBox="0 0 16 16" width="20" height="20" fill="currentColor" aria-hidden="true"><path d="M4 2.5v11l9-5.5z"/></svg>
        </button>
        <div class="min-w-0 flex-1">
          <p id="quizStage" class="text-sm font-semibold text-white"></p>
          <div class="mt-2 h-1.5 overflow-hidden rounded-full bg-zinc-800"><div id="quizBar" class="h-full bg-[#fa2d48]" style="width:0%"></div></div>
        </div>
      </div>
      <button type="button" id="quizMore" class="mt-3 text-xs font-semibold text-zinc-300 underline-offset-2 hover:text-white hover:underline"></button>
      <p class="mt-5 text-sm font-semibold text-white" id="quizAsk">Which album is this?</p>
      <div class="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2" role="group" aria-labelledby="quizAsk">
        ${q.options
          .map(
            (o) => `<button type="button" data-slug="${esc(o.slug)}" class="quiz-option flex min-h-[3.25rem] items-center gap-3 rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-2 text-left transition hover:border-zinc-600 disabled:cursor-default">
              <span class="min-w-0"><span class="block truncate text-sm font-semibold text-white">${esc(o.title)}</span><span class="block truncate text-[11px] text-zinc-400">${esc(o.artist)}${o.year ? ` &middot; ${o.year}` : ""}</span></span>
            </button>`
          )
          .join("")}
      </div>
      <div id="quizAfter" class="mt-4"></div>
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
        result = await submit(quiz, i, btn.dataset.slug, stage);
      } catch (err) {
        after.innerHTML = `<p class="text-sm text-rose-300" role="alert">${esc(err.message)}</p>`;
        if (/ended/.test(err.message)) return;
        root.querySelectorAll(".quiz-option").forEach((b) => (b.disabled = false));
        playBtn.disabled = moreBtn.disabled = false;
        return;
      }
      root.querySelectorAll(".quiz-option").forEach((b) => {
        if (b.dataset.slug === result.answer) b.classList.add("border-emerald-400", "bg-emerald-500/15");
        else if (b === btn) b.classList.add("border-rose-400", "bg-rose-500/15");
      });
      day.answers.push({ picked: btn.dataset.slug, points: result.points, answer: result.answer });
      saveGuest();
      const answer = q.options.find((o) => o.slug === result.answer);
      const last = day.answers.length === quiz.questions.length;
      after.innerHTML = `
        <p class="text-sm font-semibold ${result.correct ? "text-emerald-300" : "text-rose-300"}" role="status">${
          result.correct ? `Correct! +${result.points}` : `Not quite. It was <a href="/album/${encodeURIComponent(answer.slug)}" class="underline">${esc(answer.title)}</a>.`
        }</p>
        <button type="button" id="quizNext" class="mt-3 rounded-xl bg-zinc-100 px-4 py-2.5 text-sm font-bold text-zinc-950 transition hover:bg-white">${last ? "See your score" : "Next question"}</button>`;
      const next = document.getElementById("quizNext");
      next.focus();
      next.addEventListener("click", () => renderQuestion(quiz, day, ctx));
    })
  );
  playBtn.focus();
}

async function start() {
  let quiz;
  try {
    quiz = await api("/api/quiz");
  } catch (_) {
    root.innerHTML = `<p class="text-sm text-rose-300">Today's quiz couldn't load. Try again in a moment.</p>`;
    return;
  }
  const store = readStore();
  const ctx = { signedIn: Boolean(quiz.signedIn), store };
  // Members carry on from their recorded answers (any device); guests from this browser.
  const day = ctx.signedIn
    ? { answers: (quiz.mine || []).sort((a, b) => a.question - b.question).map((a) => ({ picked: a.picked, points: a.points, answer: a.answer, skipped: a.picked === null })) }
    : store.days?.[quiz.date] || { answers: [] };
  if (day.answers.length >= quiz.questions.length) return renderResults(quiz, day, ctx);
  if (day.answers.length) return renderQuestion(quiz, day, ctx);
  const streakNote = !ctx.signedIn && store.streak && store.lastPlayed === dayBefore(quiz.date) ? ` You're on a ${store.streak}-day streak.` : "";
  root.innerHTML = `
    <div class="${panelCls}">
      <p class="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">Quiz #${quiz.number} &middot; ${esc(quiz.date)}</p>
      <p class="mt-2 text-sm text-zinc-300">${quiz.questions.length} albums. Turn your sound on.${streakNote}</p>
      ${ctx.signedIn ? "" : `<p class="mt-1 text-xs text-zinc-400"><a href="/#/sign-in/quiz" class="underline hover:text-white">Sign in</a> first to save your score and join the leaderboard.</p>`}
      <button type="button" id="quizStart" class="mt-4 rounded-xl bg-[#d91c37] px-5 py-3 text-sm font-bold text-white transition hover:bg-[#c01831]">Start today's quiz</button>
    </div>`;
  document.getElementById("quizStart").addEventListener("click", () => renderQuestion(quiz, day, ctx));
}

if (root) start();
