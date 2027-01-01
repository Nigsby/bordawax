-- The quiz gets a Hard mode (name the track, from four on the same album) alongside the
-- Normal one (name the album). Answers and saved daily quizzes are now kept per mode;
-- everything recorded so far was Normal.
CREATE TABLE quiz_answers_new (
  user_id     TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  quiz_date   TEXT NOT NULL,                          -- "YYYY-MM-DD" (UTC day)
  mode        TEXT NOT NULL DEFAULT 'normal' CHECK (mode IN ('normal', 'hard')),
  question    INTEGER NOT NULL CHECK (question BETWEEN 0 AND 9),
  picked      TEXT,                                   -- album slug (Normal) or track title (Hard) chosen; NULL = no clip
  stage       INTEGER NOT NULL CHECK (stage BETWEEN 0 AND 2),  -- 0 = 5 s, 1 = 10 s, 2 = 30 s
  points      INTEGER NOT NULL CHECK (points BETWEEN 0 AND 3),
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (user_id, quiz_date, mode, question)
);
INSERT INTO quiz_answers_new (user_id, quiz_date, mode, question, picked, stage, points, created_at)
  SELECT user_id, quiz_date, 'normal', question, picked, stage, points, created_at FROM quiz_answers;
DROP TABLE quiz_answers;
ALTER TABLE quiz_answers_new RENAME TO quiz_answers;
CREATE INDEX idx_quiz_answers_date ON quiz_answers (quiz_date, mode, user_id);

CREATE TABLE quiz_days_new (
  quiz_date   TEXT NOT NULL,
  mode        TEXT NOT NULL DEFAULT 'normal' CHECK (mode IN ('normal', 'hard')),
  quiz_json   TEXT NOT NULL,                          -- the built quiz, answers included
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (quiz_date, mode)
);
INSERT INTO quiz_days_new (quiz_date, mode, quiz_json, created_at) SELECT quiz_date, 'normal', quiz_json, created_at FROM quiz_days;
DROP TABLE quiz_days;
ALTER TABLE quiz_days_new RENAME TO quiz_days;
