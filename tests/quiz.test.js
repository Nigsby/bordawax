import { test } from "node:test";
import assert from "node:assert/strict";

// The daily "Beat the Intro" quiz (src/quiz.js).
const { buildHardQuiz, buildQuiz, quizDate, QUESTIONS_PER_DAY, RESERVE_QUESTIONS } = await import("../src/quiz.js");
const { titleKey } = await import("../js/apple-match.js");
const TOTAL = QUESTIONS_PER_DAY + RESERVE_QUESTIONS;

const GENRES = ["Rock", "Pop", "Hip-Hop", "Jazz"];
const pool = Array.from({ length: 60 }, (_, i) => ({
  slug: `album-${i}`,
  title: `Album ${i}`,
  artist: `Artist ${i % 30}`,
  year: 1960 + (i % 6) * 10,
  genre: GENRES[i % 4],
  appleId: String(100000 + i),
  tracks: Array.from({ length: 6 + (i % 5) }, (_, n) => `Song ${n + 1} of ${i}`),
}));

test("everyone gets the same quiz for a date, and a different one the next day", () => {
  const a = buildQuiz("2027-01-05", pool);
  const b = buildQuiz("2027-01-05", [...pool].reverse());
  assert.deepEqual(b, a, "the same albums in a different order give the identical quiz");
  assert.notDeepEqual(buildQuiz("2027-01-06", pool).questions.map((q) => q.answer), a.questions.map((q) => q.answer));
  assert.equal(a.number, 6, "quiz #1 was launch day, 31 December 2026");
});

test("each question has four different albums by four artists, including the answer", () => {
  const quiz = buildQuiz("2027-02-14", pool);
  assert.equal(quiz.count, QUESTIONS_PER_DAY);
  assert.equal(quiz.questions.length, TOTAL, "five questions plus reserves for unplayable clips");
  assert.equal(new Set(quiz.questions.map((q) => pool.find((p) => p.slug === q.answer).artist)).size, TOTAL, "no artist twice in a day");
  for (const q of quiz.questions) {
    assert.equal(q.options.length, 4);
    assert.ok(q.options.some((o) => o.slug === q.answer));
    assert.equal(new Set(q.options.map((o) => o.slug)).size, 4);
    assert.equal(new Set(q.options.map((o) => o.artist)).size, 4);
    assert.match(q.appleId, /^\d+$/);
    assert.ok(Number.isInteger(q.trackSeed));
  }
});

test("wrong answers come from the answer's genre or decade where possible", () => {
  const quiz = buildQuiz("2027-03-01", pool);
  for (const q of quiz.questions) {
    const answer = pool.find((p) => p.slug === q.answer);
    for (const o of q.options) {
      const album = pool.find((p) => p.slug === o.slug);
      assert.ok(album.genre === answer.genre || Math.floor(album.year / 10) === Math.floor(answer.year / 10), `${o.slug} is close to ${answer.slug}`);
    }
  }
});

test("a quiz needs enough albums, and the day is the UTC date", () => {
  assert.throws(() => buildQuiz("2027-01-01", pool.slice(0, 20)), /Not enough albums/);
  assert.equal(quizDate(Date.UTC(2027, 0, 1, 23, 59)), "2027-01-01");
});

// ---- API: answers checked on the server, members' answers, leaderboards, stats ----
const { createD1, repoAssets, signIn } = await import("./helpers/d1.mjs");
const { default: worker } = await import("../src/worker.js");
const { invalidateCatalog } = await import("../src/catalog-db.js");
const { quizStats } = await import("../src/quiz.js");

async function apiSetup() {
  invalidateCatalog();
  const DB = createD1();
  const now = Date.now();
  for (const a of pool) {
    await DB.prepare(
      "INSERT INTO albums (slug, title, artist, year, genre, label, note, tracks_json, track_source, hidden, apple_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'L', '', ?, 'wikipedia', 0, ?, ?, ?)"
    )
      .bind(a.slug, a.title, a.artist, a.year, a.genre, JSON.stringify(a.tracks.map((title, n) => ({ number: n + 1, title }))), a.appleId, now, now)
      .run();
  }
  const ann = await signIn(DB, { id: "u1", handle: "ann", isAdmin: false });
  const bob = await signIn(DB, { id: "u2", handle: "bob", isAdmin: false });
  const env = { DB, ASSETS: repoAssets };
  const call = (method, path, body, cookie) =>
    worker.fetch(
      new Request(`https://bordawax.com${path}`, {
        method,
        headers: { ...(cookie ? { Cookie: cookie } : {}), Origin: "https://bordawax.com", ...(body ? { "Content-Type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      }),
      env
    );
  const answerOf = async (i, mode = "normal") =>
    JSON.parse((await DB.prepare("SELECT quiz_json FROM quiz_days WHERE mode = ?").bind(mode).first()).quiz_json).questions[i].answer;
  return { DB, call, ann, bob, answerOf };
}

test("the quiz API never sends the answers, and checks a guess on the server", async () => {
  const { call, answerOf } = await apiSetup();
  const quiz = await (await call("GET", "/api/quiz")).json();
  assert.equal(quiz.questions.length, TOTAL);
  assert.ok(quiz.questions.every((q) => !("answer" in q)), "no answers in the quiz");
  assert.equal(quiz.mine, null);
  const right = await answerOf(0);
  const wrong = quiz.questions[0].options.find((o) => o.slug !== right).slug;
  const ok = await (await call("POST", "/api/quiz/answer", { date: quiz.date, question: 0, pick: right, stage: 1 })).json();
  assert.deepEqual([ok.correct, ok.points, ok.recorded], [true, 2, false]);
  const no = await (await call("POST", "/api/quiz/answer", { date: quiz.date, question: 0, pick: wrong, stage: 0 })).json();
  assert.deepEqual([no.correct, no.points, no.answer], [false, 0, right]);
  assert.equal((await call("POST", "/api/quiz/answer", { date: "2000-01-01", question: 0, pick: right, stage: 0 })).status, 409);
  assert.equal((await call("POST", "/api/quiz/answer", { date: quiz.date, question: 0, pick: "not-an-option", stage: 0 })).status, 400);
});

test("a member's first answer counts, carries over to another visit, and the day's quiz is fixed", async () => {
  const { DB, call, ann, answerOf } = await apiSetup();
  const quiz = await (await call("GET", "/api/quiz", null, ann)).json();
  const right = await answerOf(2);
  const wrong = quiz.questions[2].options.find((o) => o.slug !== right).slug;
  await call("POST", "/api/quiz/answer", { date: quiz.date, question: 2, pick: wrong, stage: 0 }, ann);
  const retry = await (await call("POST", "/api/quiz/answer", { date: quiz.date, question: 2, pick: right, stage: 0 }, ann)).json();
  assert.deepEqual([retry.correct, retry.points, retry.recorded], [false, 0, true], "a second try gets the first answer's result");
  const again = await (await call("GET", "/api/quiz", null, ann)).json();
  assert.deepEqual(again.mine.map((a) => [a.question, a.picked, a.answer]), [[2, wrong, right]]);
  // Albums changing later in the day don't change today's quiz.
  await DB.prepare("UPDATE albums SET apple_id = NULL WHERE slug = ?").bind(right).run();
  invalidateCatalog();
  assert.equal(await answerOf(2), right);
});

test("today's and all-time leaderboards rank members by points", async () => {
  const { call, ann, bob, answerOf } = await apiSetup();
  const quiz = await (await call("GET", "/api/quiz")).json();
  for (let i = 0; i < QUESTIONS_PER_DAY; i++) {
    await call("POST", "/api/quiz/answer", { date: quiz.date, question: i, pick: await answerOf(i), stage: 0 }, ann);
    if (i < 2) await call("POST", "/api/quiz/answer", { date: quiz.date, question: i, pick: await answerOf(i), stage: 2 }, bob);
  }
  const board = await (await call("GET", "/api/quiz/leaderboard", null, bob)).json();
  assert.deepEqual(board.daily.map((r) => [r.handle, r.points, r.you]), [["ann", 15, false], ["bob", 2, true]]);
  assert.deepEqual(board.allTime.map((r) => [r.handle, r.points, r.days]), [["ann", 15, 1], ["bob", 2, 1]]);
  assert.deepEqual(board.me.daily, { rank: 2, of: 2, points: 2 });
  const me = await (await call("GET", "/api/quiz/me", null, ann)).json();
  assert.equal(me.bestScore, 15);
  assert.ok(me.badges.find((b) => b.id === "perfect").earned);
  assert.equal((await call("GET", "/api/quiz/me")).status, 401);
});

test("quizStats counts streaks back from today and awards badges", () => {
  const rows = (dates, points = 3, stage = 0) => dates.flatMap((d) => Array.from({ length: 5 }, () => ({ quiz_date: d, points, stage })));
  const s = quizStats(rows(["2027-01-01", "2027-01-02", "2027-01-03", "2027-01-05", "2027-01-06"]), "2027-01-06");
  assert.equal(s.played, 5);
  assert.equal(s.streak, 2, "5th and 6th");
  assert.equal(s.bestStreak, 3, "1st to 3rd");
  assert.equal(s.bestScore, 15);
  const earned = s.badges.filter((b) => b.earned).map((b) => b.id);
  assert.deepEqual(earned, ["first", "perfect", "streak3", "sharp25"]);
  // Not played today yet: the streak still runs from yesterday.
  assert.equal(quizStats(rows(["2027-01-05", "2027-01-06"]), "2027-01-07").streak, 2);
  assert.equal(quizStats(rows(["2027-01-04"]), "2027-01-07").streak, 0);
});

test("the Hard quiz asks for a track from four on the album, the same for everyone", () => {
  const quiz = buildHardQuiz("2027-01-09", pool);
  assert.deepEqual(buildHardQuiz("2027-01-09", [...pool].reverse()), quiz);
  assert.equal(quiz.mode, "hard");
  assert.equal(quiz.questions.length, TOTAL);
  assert.equal(new Set(quiz.questions.map((q) => q.album.artist)).size, TOTAL);
  for (const q of quiz.questions) {
    const album = pool.find((a) => a.slug === q.album.slug);
    assert.equal(q.options.length, 4);
    assert.equal(new Set(q.options.map((o) => o.title)).size, 4);
    assert.ok(q.options.every((o) => album.tracks.includes(o.title)), "every option is a track on that album");
    assert.equal(album.tracks[q.trackIndex], q.answer, "the clip position is the answer's position");
    assert.equal(q.trackKey, titleKey(q.answer), "the clip is found on Apple's album by this title key");
  }
  // Albums without four differently named tracks can't make a question.
  assert.throws(() => buildHardQuiz("2027-01-09", pool.map((a) => ({ ...a, tracks: a.tracks.slice(0, 3) }))), /Not enough albums/);
  assert.equal(titleKey("Paranoid Android - Remastered"), titleKey("Paranoid Android"), "edition suffixes don't change the key");
});

test("Hard answers are checked by track title, recorded separately, and ranked on their own boards", async () => {
  const { call, ann, bob, answerOf } = await apiSetup();
  const hard = await (await call("GET", "/api/quiz?mode=hard", null, ann)).json();
  assert.equal(hard.mode, "hard");
  assert.ok(hard.questions.every((q) => !("answer" in q) && q.album && Number.isInteger(q.trackIndex)));
  assert.equal((await call("GET", "/api/quiz?mode=silly")).status, 400);
  for (let i = 0; i < QUESTIONS_PER_DAY; i++) {
    const r = await (await call("POST", "/api/quiz/answer", { date: hard.date, mode: "hard", question: i, pick: await answerOf(i, "hard"), stage: i ? 0 : 1 }, ann)).json();
    assert.equal(r.correct, true);
  }
  const normal = await (await call("GET", "/api/quiz", null, ann)).json();
  assert.deepEqual(normal.mine, [], "Hard answers don't count towards today's Normal quiz");
  await call("POST", "/api/quiz/answer", { date: normal.date, question: 0, pick: await answerOf(0), stage: 0 }, bob);
  const hardBoard = await (await call("GET", "/api/quiz/leaderboard?mode=hard")).json();
  assert.deepEqual(hardBoard.daily.map((r) => [r.handle, r.points]), [["ann", 14]]);
  const normalBoard = await (await call("GET", "/api/quiz/leaderboard")).json();
  assert.deepEqual(normalBoard.daily.map((r) => [r.handle, r.points]), [["bob", 3]]);
  const me = await (await call("GET", "/api/quiz/me", null, ann)).json();
  assert.ok(me.badges.find((b) => b.id === "deepcut").earned, "14 on a Hard quiz earns Deep cut");
  assert.equal(me.history[0].mode, "hard");
  assert.equal((await call("POST", "/api/quiz/answer", { date: hard.date, mode: "hard", question: 0, pick: "Not a track", stage: 0 })).status, 400);
});

test("quizStats: Normal and Hard on one day are two quizzes but one streak day", () => {
  const day = (date, mode, points) => Array.from({ length: 5 }, () => ({ quiz_date: date, mode, points, stage: 1 }));
  const s = quizStats([...day("2027-01-01", "normal", 2), ...day("2027-01-01", "hard", 1), ...day("2027-01-02", "hard", 2)], "2027-01-02");
  assert.equal(s.played, 3);
  assert.equal(s.streak, 2);
  assert.equal(s.badges.find((b) => b.id === "deepcut").earned, true, "10 on a Hard quiz");
  assert.equal(quizStats(day("2027-01-02", "normal", 3), "2027-01-02").badges.find((b) => b.id === "deepcut").earned, false);
});

test("reserve questions stand in for unplayable clips: a member still gets only five answers a day", async () => {
  const { call, ann, answerOf } = await apiSetup();
  const quiz = await (await call("GET", "/api/quiz", null, ann)).json();
  // Questions 0 and 2 "wouldn't play"; the member answers 1, 3, 4, 5 and 6 instead.
  for (const i of [1, 3, 4, 5, 6]) {
    const r = await call("POST", "/api/quiz/answer", { date: quiz.date, question: i, pick: await answerOf(i), stage: 0 }, ann);
    assert.equal(r.status, 200, `question ${i}`);
  }
  const sixth = await call("POST", "/api/quiz/answer", { date: quiz.date, question: 7, pick: await answerOf(7), stage: 0 }, ann);
  assert.equal(sixth.status, 409, "no sixth answer");
  // Re-sending an answered question still returns its recorded result.
  assert.equal((await call("POST", "/api/quiz/answer", { date: quiz.date, question: 3, pick: await answerOf(3), stage: 0 }, ann)).status, 200);
  const board = await (await call("GET", "/api/quiz/leaderboard")).json();
  assert.deepEqual(board.daily.map((r) => [r.handle, r.points, r.answered]), [["ann", 15, 5]]);
});

test("the archive lists the last 10 days back to launch day", async () => {
  const { archiveDates, ARCHIVE_DAYS } = await import("../src/quiz.js");
  assert.equal(ARCHIVE_DAYS, 10);
  assert.deepEqual(archiveDates("2027-01-03"), ["2027-01-02", "2027-01-01", "2026-12-31"], "nothing before launch day");
  const later = archiveDates("2027-03-01");
  assert.equal(later.length, 10);
  assert.deepEqual([later[0], later.at(-1)], ["2027-02-28", "2027-02-19"]);
});

test("archive quizzes play for practice: checked but never recorded, and old days are refused", async () => {
  const { DB, call, ann } = await apiSetup();
  const { archiveDates } = await import("../src/quiz.js");
  const yesterday = archiveDates()[0];
  const archive = await (await call("GET", "/api/quiz/archive")).json();
  assert.equal(archive.days[0].date, yesterday);
  const past = await (await call("GET", `/api/quiz?date=${yesterday}&mode=hard`, null, ann)).json();
  assert.deepEqual([past.date, past.mode, past.archive, past.mine], [yesterday, "hard", true, null]);
  assert.ok(past.questions.every((q) => !("answer" in q)));
  const saved = JSON.parse((await DB.prepare("SELECT quiz_json FROM quiz_days WHERE quiz_date = ? AND mode = 'hard'").bind(yesterday).first()).quiz_json);
  const r = await (await call("POST", "/api/quiz/answer", { date: yesterday, mode: "hard", question: 0, pick: saved.questions[0].answer, stage: 0 }, ann)).json();
  assert.deepEqual([r.correct, r.points, r.recorded, r.archive], [true, 3, false, true]);
  assert.equal((await DB.prepare("SELECT COUNT(*) AS n FROM quiz_answers").first()).n, 0, "practice answers aren't stored");
  assert.equal((await (await call("GET", "/api/quiz/leaderboard?mode=hard")).json()).allTime.length, 0);
  assert.equal((await call("GET", "/api/quiz?date=2020-01-01")).status, 404);
  assert.equal((await call("GET", "/api/quiz?date=yesterday")).status, 404);
  assert.equal((await call("POST", "/api/quiz/answer", { date: "2020-01-01", question: 0, pick: "x", stage: 0 })).status, 409);
});

test("saved quizzes that rotate out of the archive are deleted when a new day's quiz is built", async () => {
  const { DB, call } = await apiSetup();
  const old = new Date(Date.now() - 20 * 86_400_000).toISOString().slice(0, 10);
  await DB.prepare("INSERT INTO quiz_days (quiz_date, mode, quiz_json, created_at) VALUES (?, 'normal', '{}', 0)").bind(old).run();
  await call("GET", "/api/quiz");
  assert.equal((await DB.prepare("SELECT COUNT(*) AS n FROM quiz_days WHERE quiz_date = ?").bind(old).first()).n, 0);
  assert.equal((await DB.prepare("SELECT COUNT(*) AS n FROM quiz_days").first()).n, 1, "today's stays");
});

test("no album appears twice in a day's quiz, even when the catalogue lists it under two artist spellings", () => {
  const twin = (a, artist) => ({ ...a, slug: `${a.slug}-twin`, artist, appleId: `${a.appleId}9` });
  const withTwins = [...pool, twin(pool[3], "The Artist 3"), twin(pool[10], "artist 10!")];
  const key = (o) => o.title.toLowerCase();
  for (let day = 0; day < 60; day++) {
    const date = new Date(Date.UTC(2027, 0, 1 + day)).toISOString().slice(0, 10);
    const quiz = buildQuiz(date, withTwins);
    const seen = new Set();
    for (const q of quiz.questions) {
      assert.equal(new Set(q.options.map(key)).size, q.options.length, `${date}: an album twice in one question`);
      for (const o of q.options) {
        assert.ok(!seen.has(key(o)), `${date}: ${o.title} in two questions`);
        seen.add(key(o));
      }
    }
  }
});
