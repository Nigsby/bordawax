-- Signed-in members' answers to the daily "Beat the Intro" quiz (src/quiz.js): one row per
-- question answered, first answer only. Score history, streaks, badges and the daily and
-- all-time leaderboards are all worked out from these rows.
CREATE TABLE quiz_answers (
  user_id     TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  quiz_date   TEXT NOT NULL,                          -- "YYYY-MM-DD" (UTC day)
  question    INTEGER NOT NULL CHECK (question BETWEEN 0 AND 9),
  picked      TEXT,                                   -- album slug chosen (NULL: no clip, skipped)
  stage       INTEGER NOT NULL CHECK (stage BETWEEN 0 AND 2),  -- 0 = 5 s, 1 = 10 s, 2 = 30 s
  points      INTEGER NOT NULL CHECK (points BETWEEN 0 AND 3),
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (user_id, quiz_date, question)
);
CREATE INDEX idx_quiz_answers_date ON quiz_answers (quiz_date, user_id);

-- Each day's quiz, saved the first time it's asked for, so it stays the same all day even
-- if albums are imported or edited meanwhile (answers are checked against this copy).
CREATE TABLE quiz_days (
  quiz_date   TEXT PRIMARY KEY,                       -- "YYYY-MM-DD" (UTC day)
  quiz_json   TEXT NOT NULL,                          -- buildQuiz() output, answers included
  created_at  INTEGER NOT NULL
);
