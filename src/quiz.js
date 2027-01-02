/**
 * @fileoverview The daily "Beat the intro" quiz: five albums a day, the same for everyone,
 * picked from albums with an Apple Music match (albums.apple_id) so the browser can play
 * a 30-second preview from each (Apple refuses our server, see js/apple-match.js).
 *
 * Two modes, each its own daily quiz and leaderboards (?mode=normal|hard on every route):
 * Normal names the album from four; Hard tells you the album and asks which of four of its
 * tracks is playing.
 *
 *   GET  /api/quiz              today's quiz (UTC day), answers left out: { date, number, mode,
 *                               questions: [{ appleId, trackSeed, options: [{ slug, title, artist,
 *                               year, cover }] }], mine: [answers so far] | null (signed out) }
 *   POST /api/quiz/answer       { date, mode, question, pick, stage } -> { correct, answer, points };
 *                               members' first answer to each question is recorded
 *   GET  /api/quiz/leaderboard  today's and all-time tables, top 20 plus your own place
 *   GET  /api/quiz/me           your score history, streaks and badges (members)
 *   GET  /api/quiz/archive      the last ARCHIVE_DAYS days' quizzes, to play for practice
 *
 * Archive quizzes (?date=YYYY-MM-DD on /api/quiz, date in the answer body) are checked the
 * same way but never recorded: no leaderboards, streaks or badges. Saved quizzes older than
 * the archive are deleted when a new day's quiz is first built.
 *   GET  /quiz                  the quiz page (js/quiz.js plays it)
 *
 * Wrong options come from the same genre or decade as the answer, so the quiz is about
 * recognising the record, not ruling out the obviously different ones. Answers are checked
 * here, so the leaderboard can't be topped by reading them. How much of the clip a player
 * heard (the stage) is reported by the browser and taken on trust.
 */

import { currentUser } from "./auth.js";
import { loadCatalogPayload } from "./catalog-db.js";
import { HttpError, json, readJson } from "./http.js";
import { normTitle, titleKey } from "../js/apple-match.js";
import { SITE_ORIGIN, pageShell } from "./pages/html.js";

export const QUESTIONS_PER_DAY = 5;
// Spare questions after the five: used in order when a clip won't play (no Apple preview,
// or Apple's edition lacks the track), so every player still gets five they can hear.
export const RESERVE_QUESTIONS = 3;
const TOTAL_QUESTIONS = QUESTIONS_PER_DAY + RESERVE_QUESTIONS;
export const ARCHIVE_DAYS = 10;
export const STAGE_POINTS = [3, 2, 1]; // 5 s, 10 s, 30 s
export const MODES = ["normal", "hard"];

/** The mode asked for (?mode= or a body's mode), Normal by default. */
function modeOf(value) {
  const mode = value || "normal";
  if (!MODES.includes(mode)) throw new HttpError(400, `mode must be one of: ${MODES.join(", ")}`);
  return mode;
}
const BOARD_SIZE = 20;
const OPTIONS_PER_QUESTION = 4;
// Day 1 of the quiz, so each day's quiz has a number to share ("Bordawax Quiz #12").
const FIRST_DAY = Date.UTC(2026, 11, 31); // launch day

/** "YYYY-MM-DD" for a time in UTC. */
export function quizDate(now = Date.now()) {
  return new Date(now).toISOString().slice(0, 10);
}

const addDays = (date, n) => quizDate(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000);
const LAUNCH_DATE = "2026-12-31";

/** The archive's dates, newest first: the ARCHIVE_DAYS days before today, from launch day on. */
export function archiveDates(today = quizDate()) {
  return Array.from({ length: ARCHIVE_DAYS }, (_, i) => addDays(today, -(i + 1))).filter((d) => d >= LAUNCH_DATE);
}

/** The quiz date asked for: today by default, or a day in the archive. */
function dateOf(value, today = quizDate()) {
  if (!value || value === today) return today;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !archiveDates(today).includes(value)) {
    throw new HttpError(404, `That quiz isn't available: the archive keeps the last ${ARCHIVE_DAYS} days`);
  }
  return value;
}

/** Small seeded PRNG (mulberry32), so every visitor gets the same quiz for a date. */
function random(seedText) {
  let h = 1779033703 ^ seedText.length;
  for (let i = 0; i < seedText.length; i++) h = Math.imul(h ^ seedText.charCodeAt(i), 3432918353), (h = (h << 13) | (h >>> 19));
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const shuffle = (items, rand) => {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

/**
 * Builds the quiz for a date from the albums that have an Apple Music match.
 * @param {string} date "YYYY-MM-DD"
 * @param {{ slug: string, title: string, artist: string, year: number, genre: string, cover?: string | null, appleId: string }[]} pool
 */
export function buildQuiz(date, pool) {
  if (pool.length < TOTAL_QUESTIONS * OPTIONS_PER_QUESTION) throw new HttpError(503, "Not enough albums with previews for a quiz");
  // Sorted first: the database returns rows in no fixed order, and every visitor must get the same quiz.
  pool = [...pool].sort((a, b) => a.slug.localeCompare(b.slug));
  const rand = random(`bordawax-quiz-${date}`);
  // The catalogue can hold one album twice under different artist spellings (Doggystyle as
  // "Snoop Dogg" and "Snoop Doggy Dogg"), so albums and artists are compared loosely.
  const loose = (text) => String(text || "").toLowerCase().replace(/^the\s+/, "").replace(/[^a-z0-9]/g, "");
  const albumKey = (a) => loose(a.title);
  // Avoid two questions from the same artist on one day.
  const answers = [];
  for (const album of shuffle(pool, rand)) {
    if (answers.some((a) => loose(a.artist) === loose(album.artist) || albumKey(a) === albumKey(album))) continue;
    answers.push(album);
    if (answers.length === TOTAL_QUESTIONS) break;
  }
  const decade = (y) => Math.floor((y || 0) / 10);
  const option = (a) => ({ slug: a.slug, title: a.title, artist: a.artist, year: a.year || null, cover: a.cover || null });
  // No album appears twice in a day's quiz, as an answer or a wrong answer, reserves included.
  const used = new Set(answers.map(albumKey));
  const questions = answers.map((answer) => {
    const others = pool.filter((a) => loose(a.artist) !== loose(answer.artist) && !used.has(albumKey(a)));
    // Closest decoys first: same genre and decade, then either, then anything.
    const tiers = [
      others.filter((a) => a.genre === answer.genre && decade(a.year) === decade(answer.year)),
      others.filter((a) => a.genre === answer.genre || decade(a.year) === decade(answer.year)),
      others,
    ];
    const decoys = [];
    for (const tier of tiers) {
      for (const a of shuffle(tier, rand)) {
        if (decoys.length === OPTIONS_PER_QUESTION - 1) break;
        if (!decoys.some((d) => albumKey(d) === albumKey(a) || loose(d.artist) === loose(a.artist))) decoys.push(a);
      }
    }
    for (const d of decoys) used.add(albumKey(d));
    return {
      appleId: answer.appleId,
      // Which preview to play is chosen in the browser from Apple's track list; this keeps it the same for everyone.
      trackSeed: Math.floor(rand() * 1_000_000),
      answer: answer.slug,
      options: shuffle([answer, ...decoys], rand).map(option),
    };
  });
  return { date, mode: "normal", count: QUESTIONS_PER_DAY, number: Math.floor((Date.parse(`${date}T00:00:00Z`) - FIRST_DAY) / 86_400_000) + 1, questions };
}

/**
 * The Hard quiz for a date: five albums, each with a track to play and three other tracks
 * from the same album as the wrong answers.
 * Tracks come from the album's Wikipedia tracklist; the browser plays Apple's preview of the
 * track whose title matches trackKey (or, failing that, the one at trackIndex if its title is
 * one of the options), and skips the question if there's neither.
 * @param {string} date
 * @param {{ slug: string, title: string, artist: string, year: number, cover?: string | null, appleId: string, tracks: string[] }[]} pool
 */
export function buildHardQuiz(date, pool) {
  // Albums with at least four differently named tracks.
  pool = pool
    .filter((a) => new Set((a.tracks || []).map(normTitle)).size >= OPTIONS_PER_QUESTION)
    .sort((a, b) => a.slug.localeCompare(b.slug));
  if (pool.length < TOTAL_QUESTIONS) throw new HttpError(503, "Not enough albums with tracklists for a hard quiz");
  const rand = random(`bordawax-quiz-hard-${date}`);
  const albums = [];
  for (const album of shuffle(pool, rand)) {
    if (albums.some((a) => a.artist === album.artist)) continue;
    albums.push(album);
    if (albums.length === TOTAL_QUESTIONS) break;
  }
  const questions = albums.map((album) => {
    const trackIndex = Math.floor(rand() * album.tracks.length);
    const answer = album.tracks[trackIndex];
    const decoys = [];
    for (const t of shuffle(album.tracks, rand)) {
      if (decoys.length === OPTIONS_PER_QUESTION - 1) break;
      if (normTitle(t) !== normTitle(answer) && !decoys.some((d) => normTitle(d) === normTitle(t))) decoys.push(t);
    }
    return {
      appleId: album.appleId,
      trackIndex,
      trackKey: titleKey(answer),
      album: { slug: album.slug, title: album.title, artist: album.artist, year: album.year || null, cover: album.cover || null },
      answer,
      options: shuffle([answer, ...decoys], rand).map((title) => ({ title })),
    };
  });
  return { date, mode: "hard", count: QUESTIONS_PER_DAY, number: Math.floor((Date.parse(`${date}T00:00:00Z`) - FIRST_DAY) / 86_400_000) + 1, questions };
}

async function quizPool(env) {
  const payload = await loadCatalogPayload(env);
  if (payload.source === "static") return [];
  const { results } = await env.DB.prepare("SELECT slug, apple_id, tracks_json FROM albums WHERE apple_id IS NOT NULL AND hidden = 0").all();
  const titles = (json) => {
    try {
      return JSON.parse(json || "[]").map((t) => t.title).filter(Boolean);
    } catch (_) {
      return [];
    }
  };
  return results
    .filter((r) => payload.albums[r.slug])
    .map((r) => ({
      ...payload.albums[r.slug],
      slug: r.slug,
      appleId: String(r.apple_id),
      cover: payload.albums[r.slug].thumb || payload.albums[r.slug].cover,
      tracks: titles(r.tracks_json),
    }));
}

/**
 * Today's quiz. Built from the albums with previews the first time it's asked for, then saved
 * (quiz_days) so it stays the same all day for everyone, whatever is imported meanwhile.
 */
// Kept in memory per database (the Worker has one; tests make many), date and mode.
const cachedQuiz = new WeakMap();
async function quizFor(env, mode = "normal", date = quizDate()) {
  const cache = cachedQuiz.get(env.DB) || new Map();
  cachedQuiz.set(env.DB, cache);
  const key = `${date}|${mode}`;
  if (cache.has(key)) return cache.get(key);
  const read = () => env.DB.prepare("SELECT quiz_json FROM quiz_days WHERE quiz_date = ? AND mode = ?").bind(date, mode).first();
  let row = await read();
  if (!row) {
    const pool = await quizPool(env);
    const built = mode === "hard" ? buildHardQuiz(date, pool) : buildQuiz(date, pool);
    // Two first requests at once: the first insert wins and both read it back.
    await env.DB.prepare("INSERT OR IGNORE INTO quiz_days (quiz_date, mode, quiz_json, created_at) VALUES (?, ?, ?, ?)")
      .bind(date, mode, JSON.stringify(built), Date.now())
      .run();
    row = await read();
    // A new day: drop saved quizzes that have rotated out of the archive.
    const oldest = archiveDates(quizDate()).at(-1) || quizDate();
    await env.DB.prepare("DELETE FROM quiz_days WHERE quiz_date < ?").bind(oldest).run();
    for (const k of cache.keys()) if (k.split("|")[0] < oldest) cache.delete(k);
  }
  const quiz = { mode, ...JSON.parse(row.quiz_json) };
  cache.set(key, quiz);
  return quiz;
}

/** The quiz as sent to players: no answers. */
export function publicQuiz(quiz) {
  return { ...quiz, questions: quiz.questions.map(({ answer, ...q }) => q) };
}

async function myAnswers(env, userId, date, mode) {
  const { results } = await env.DB.prepare(
    "SELECT question, picked, stage, points FROM quiz_answers WHERE user_id = ? AND quiz_date = ? AND mode = ? ORDER BY question"
  )
    .bind(userId, date, mode)
    .all();
  return results;
}

/** GET /api/quiz */
export async function getQuiz(request, env) {
  const params = new URL(request.url).searchParams;
  const today = quizDate();
  const date = dateOf(params.get("date"), today);
  const quiz = await quizFor(env, modeOf(params.get("mode")), date);
  if (date !== today) {
    // Practice: the same for everyone, nothing recorded, so no member state to send.
    return json({ ...publicQuiz(quiz), archive: true, mine: null, signedIn: Boolean(await currentUser(request, env)) }, 200, {
      "Cache-Control": "public, max-age=3600",
    });
  }
  const user = await currentUser(request, env);
  // A member's answers so far (with each answered question's correct album), so a quiz
  // started on one device carries on on another and can't be replayed for a better score.
  const mine = user
    ? (await myAnswers(env, user.id, quiz.date, quiz.mode)).map((a) => ({ ...a, answer: quiz.questions[a.question]?.answer || null }))
    : null;
  const headers = { "Cache-Control": user ? "private, no-store" : "public, max-age=300", Vary: "Cookie" };
  return json({ ...publicQuiz(quiz), mine, signedIn: Boolean(user) }, 200, headers);
}

/** POST /api/quiz/answer  { date, mode, question, pick: slug (Normal) | track title (Hard) | null (no clip), stage: 0-2 } */
async function postAnswer(request, env) {
  const body = await readJson(request, 2048);
  const mode = modeOf(body?.mode);
  const today = quizDate();
  // Yesterday's quiz left open past midnight now scores as practice, like any archive day.
  let date;
  try {
    date = dateOf(body?.date, today);
  } catch (_) {
    throw new HttpError(409, "That quiz has ended and left the archive");
  }
  const quiz = await quizFor(env, mode, date);
  const index = Number(body.question);
  const q = Number.isInteger(index) ? quiz.questions[index] : null;
  if (!q) throw new HttpError(400, "Unknown question");
  const stage = Number(body.stage);
  if (![0, 1, 2].includes(stage)) throw new HttpError(400, "stage must be 0, 1 or 2");
  const pick = body.pick === null ? null : String(body.pick || "");
  const optionId = (o) => (mode === "hard" ? o.title : o.slug);
  if (pick !== null && !q.options.some((o) => optionId(o) === pick)) throw new HttpError(400, "That isn't one of the options");
  const correct = pick === q.answer;
  const points = correct ? STAGE_POINTS[stage] : 0;
  const user = date === today ? await currentUser(request, env) : null;
  if (user) {
    // Five answers a day: reserve questions stand in for unplayable clips, not extra points.
    const { n } = await env.DB.prepare("SELECT COUNT(*) AS n FROM quiz_answers WHERE user_id = ? AND quiz_date = ? AND mode = ? AND question != ?")
      .bind(user.id, quiz.date, mode, index)
      .first();
    if (n >= (quiz.count || QUESTIONS_PER_DAY)) throw new HttpError(409, "You've already finished today's quiz");
    // First answer only: a second try (another tab, a replay) gets the recorded result.
    await env.DB.prepare(
      "INSERT OR IGNORE INTO quiz_answers (user_id, quiz_date, mode, question, picked, stage, points, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
    )
      .bind(user.id, quiz.date, mode, index, pick, stage, points, Date.now())
      .run();
    const saved = await env.DB.prepare("SELECT picked, points FROM quiz_answers WHERE user_id = ? AND quiz_date = ? AND mode = ? AND question = ?")
      .bind(user.id, quiz.date, mode, index)
      .first();
    return json({ correct: saved.picked === q.answer, answer: q.answer, points: saved.points, recorded: true });
  }
  return json({ correct, answer: q.answer, points, recorded: false, archive: date !== today });
}

/** GET /api/quiz/archive: the days you can still play for practice, newest first. */
async function getArchive() {
  const number = (date) => Math.floor((Date.parse(`${date}T00:00:00Z`) - FIRST_DAY) / 86_400_000) + 1;
  return json({ days: archiveDates().map((date) => ({ date, number: number(date) })), keep: ARCHIVE_DAYS }, 200, { "Cache-Control": "public, max-age=600" });
}

const displayName = (r) => r.name || r.handle;

/** GET /api/quiz/leaderboard */
async function getLeaderboard(request, env) {
  const date = quizDate();
  const mode = modeOf(new URL(request.url).searchParams.get("mode"));
  const user = await currentUser(request, env);
  // Today: everyone who answered at least one question, most points first, then who finished first.
  const { results: daily } = await env.DB.prepare(
    `SELECT a.user_id, u.handle, u.name, SUM(a.points) AS points, COUNT(*) AS answered, MAX(a.created_at) AS finished
       FROM quiz_answers a JOIN users u ON u.id = a.user_id
      WHERE a.quiz_date = ? AND a.mode = ? GROUP BY a.user_id ORDER BY points DESC, answered DESC, finished ASC`
  )
    .bind(date, mode)
    .all();
  const { results: allTime } = await env.DB.prepare(
    `SELECT a.user_id, u.handle, u.name, SUM(a.points) AS points, COUNT(DISTINCT a.quiz_date) AS days
       FROM quiz_answers a JOIN users u ON u.id = a.user_id
      WHERE a.mode = ? GROUP BY a.user_id ORDER BY points DESC, days ASC, u.handle ASC`
  )
    .bind(mode)
    .all();
  const table = (rows, extra) =>
    rows.slice(0, BOARD_SIZE).map((r, i) => ({ rank: i + 1, name: displayName(r), handle: r.handle, points: r.points, ...extra(r), you: r.user_id === user?.id }));
  const place = (rows) => {
    const i = user ? rows.findIndex((r) => r.user_id === user.id) : -1;
    return i < 0 ? null : { rank: i + 1, of: rows.length, points: rows[i].points };
  };
  return json(
    {
      date,
      mode,
      daily: table(daily, (r) => ({ answered: r.answered })),
      allTime: table(allTime, (r) => ({ days: r.days })),
      me: user ? { daily: place(daily), allTime: place(allTime) } : null,
    },
    200,
    { "Cache-Control": "private, no-store" }
  );
}

export const BADGES = [
  { id: "first", name: "First spin", text: "Played your first quiz" },
  { id: "perfect", name: "Perfect pitch", text: "Scored 15 out of 15" },
  { id: "streak3", name: "On a roll", text: "Played 3 days in a row" },
  { id: "streak7", name: "Week-long run", text: "Played 7 days in a row" },
  { id: "streak30", name: "Heavy rotation", text: "Played 30 days in a row" },
  { id: "played10", name: "Regular", text: "Played 10 quizzes" },
  { id: "played50", name: "Crate digger", text: "Played 50 quizzes" },
  { id: "played100", name: "Record collector", text: "Played 100 quizzes" },
  { id: "sharp25", name: "Sharp ears", text: "Named 25 albums or tracks from the first 5 seconds" },
  { id: "deepcut", name: "Deep cut", text: "Scored 10 or more on a Hard quiz" },
];

/**
 * Score history, streaks and badges from a member's answer rows.
 * A "quiz" is one day's Normal or Hard quiz; the streak counts days with either played.
 * @param {{ quiz_date: string, mode?: string, stage: number, points: number }[]} rows
 * @param {string} today
 */
export function quizStats(rows, today) {
  const byQuiz = new Map();
  for (const r of rows) {
    const mode = r.mode || "normal";
    const key = `${r.quiz_date}|${mode}`;
    const q = byQuiz.get(key) || { date: r.quiz_date, mode, points: 0, answered: 0 };
    q.points += r.points;
    q.answered += 1;
    byQuiz.set(key, q);
  }
  const quizzes = [...byQuiz.values()].sort((a, b) => b.date.localeCompare(a.date) || a.mode.localeCompare(b.mode));
  const byDay = new Map(quizzes.map((q) => [q.date, q]));
  const days = [...byDay.values()].sort((a, b) => b.date.localeCompare(a.date));
  const prev = (date) => new Date(Date.parse(`${date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  let best = 0;
  let run = 0;
  let last = null;
  for (const d of [...days].reverse()) {
    run = last && prev(d.date) === last ? run + 1 : 1;
    best = Math.max(best, run);
    last = d.date;
  }
  // The current streak runs back from today (or yesterday, if today's quiz isn't played yet).
  let streak = 0;
  let expect = byDay.has(today) ? today : prev(today);
  while (byDay.has(expect)) {
    streak++;
    expect = prev(expect);
  }
  const max = QUESTIONS_PER_DAY * STAGE_POINTS[0];
  const sharp = rows.filter((r) => r.stage === 0 && r.points === STAGE_POINTS[0]).length;
  const earned = new Set();
  if (quizzes.length) earned.add("first");
  if (quizzes.some((q) => q.points === max)) earned.add("perfect");
  if (best >= 3) earned.add("streak3");
  if (best >= 7) earned.add("streak7");
  if (best >= 30) earned.add("streak30");
  if (quizzes.length >= 10) earned.add("played10");
  if (quizzes.length >= 50) earned.add("played50");
  if (quizzes.length >= 100) earned.add("played100");
  if (sharp >= 25) earned.add("sharp25");
  if (quizzes.some((q) => q.mode === "hard" && q.points >= 10)) earned.add("deepcut");
  return {
    played: quizzes.length,
    totalPoints: quizzes.reduce((n, q) => n + q.points, 0),
    bestScore: quizzes.reduce((n, q) => Math.max(n, q.points), 0),
    streak,
    bestStreak: best,
    history: quizzes.slice(0, 60),
    badges: BADGES.map((b) => ({ ...b, earned: earned.has(b.id) })),
  };
}

/** GET /api/quiz/me */
async function getMyStats(request, env, deps) {
  const user = await deps.requireUser(request, env);
  const { results } = await env.DB.prepare("SELECT quiz_date, mode, stage, points FROM quiz_answers WHERE user_id = ?").bind(user.id).all();
  return json(quizStats(results, quizDate()), 200, { "Cache-Control": "private, no-store" });
}

/**
 * Quiz API routes, in the [method, pattern, handler] shape used by routes.js.
 * @param {{ requireUser: Function }} deps
 */
export function quizRoutes(deps) {
  return [
    ["GET", "/api/quiz", (req, env) => getQuiz(req, env)],
    ["POST", "/api/quiz/answer", (req, env) => postAnswer(req, env)],
    ["GET", "/api/quiz/leaderboard", (req, env) => getLeaderboard(req, env)],
    ["GET", "/api/quiz/me", (req, env) => getMyStats(req, env, deps)],
    ["GET", "/api/quiz/archive", () => getArchive()],
  ];
}

/** GET /quiz */
export function handleQuizPage() {
  const body = `
    <section class="mx-auto max-w-2xl">
      <!-- While a question is on screen (body.quiz-playing, js/quiz.js) the label and explanation fold
           away and the title shrinks, so the clip, the four answers and Next fit on one phone screen. -->
      <p class="quiz-intro-extra text-[11px] font-bold uppercase tracking-wider text-[#fa2d48]">Daily quiz</p>
      <h1 class="quiz-title mt-1 text-3xl font-black tracking-tight text-white sm:text-4xl">Beat the Intro</h1>
      <p class="quiz-intro-extra mt-2 text-sm leading-relaxed text-zinc-300">Five great albums, a few seconds of each. Name it from the first 5 seconds for 3 points, 10 seconds for 2, or the whole 30-second clip for 1. Too easy? Hard mode tells you the album and asks which track it is. New quizzes every day at midnight UTC.</p>
      <div id="quiz" class="mt-4" aria-live="polite"><p class="text-sm text-zinc-400">Loading today's quiz&hellip;</p></div>
      <noscript><p class="mt-4 text-sm text-rose-300">The quiz needs JavaScript to play the clips.</p></noscript>
    </section>
    <script type="module" src="/js/quiz.js"></script>`;
  return new Response(
    pageShell({
      current: "quiz",
      title: "Beat the Intro: the daily album quiz | Bordawax",
      description: "Five great albums a day. Name each from its first few seconds. A new quiz every day, with a streak to keep.",
      canonical: `${SITE_ORIGIN}/quiz`,
      body,
    }),
    { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "public, max-age=300" } }
  );
}

