-- Bordawax accounts, user lists, album submissions and Community snapshots.
-- Timestamps are Unix epoch milliseconds. IDs are random strings (not sequential).

CREATE TABLE users (
  id           TEXT PRIMARY KEY,
  provider     TEXT NOT NULL CHECK (provider IN ('google', 'github', 'dev')),
  provider_id  TEXT NOT NULL,
  handle       TEXT NOT NULL UNIQUE,          -- used in public list URLs: /u/:handle/:slug
  name         TEXT NOT NULL,
  email        TEXT,
  avatar_url   TEXT,
  is_admin     INTEGER NOT NULL DEFAULT 0 CHECK (is_admin IN (0, 1)),
  created_at   INTEGER NOT NULL,
  UNIQUE (provider, provider_id)
);

-- Only a SHA-256 hash of the session token is stored; the raw token lives in the cookie.
CREATE TABLE sessions (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL
);
CREATE INDEX idx_sessions_user ON sessions (user_id);
CREATE INDEX idx_sessions_expires ON sessions (expires_at);

-- Short-lived OAuth state (CSRF protection) and PKCE verifier between login and callback.
CREATE TABLE oauth_states (
  state          TEXT PRIMARY KEY,
  provider       TEXT NOT NULL,
  code_verifier  TEXT,
  redirect_to    TEXT NOT NULL DEFAULT '/',
  created_at     INTEGER NOT NULL
);

CREATE TABLE lists (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  slug        TEXT NOT NULL,
  visibility  TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'unlisted', 'public')),
  is_counted  INTEGER NOT NULL DEFAULT 0 CHECK (is_counted IN (0, 1)),
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  UNIQUE (user_id, slug)
);
-- Each user can have many lists but only one counted towards the Community ranking.
CREATE UNIQUE INDEX idx_lists_one_counted_per_user ON lists (user_id) WHERE is_counted = 1;
CREATE INDEX idx_lists_counted ON lists (is_counted);

CREATE TABLE album_submissions (
  id             TEXT PRIMARY KEY,
  submitted_by   TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  title          TEXT NOT NULL,
  artist         TEXT NOT NULL,
  year           INTEGER,
  notes          TEXT,
  status         TEXT NOT NULL DEFAULT 'pending'
                   CHECK (status IN ('pending', 'approved', 'rejected', 'imported')),
  -- Filled in by the admin on approval; used by scripts/import_albums.py
  album_slug     TEXT,
  genre          TEXT,
  label          TEXT,
  note           TEXT,
  reject_reason  TEXT,
  created_at     INTEGER NOT NULL,
  reviewed_at    INTEGER,
  imported_at    INTEGER
);
CREATE INDEX idx_submissions_status ON album_submissions (status);
CREATE INDEX idx_submissions_user ON album_submissions (submitted_by);
CREATE UNIQUE INDEX idx_submissions_slug ON album_submissions (album_slug) WHERE album_slug IS NOT NULL;

-- A list item is either a catalogue album (album_slug) or a pending submission (submission_id).
CREATE TABLE list_items (
  list_id        TEXT NOT NULL REFERENCES lists (id) ON DELETE CASCADE,
  position       INTEGER NOT NULL CHECK (position BETWEEN 1 AND 100),
  album_slug     TEXT,
  submission_id  TEXT REFERENCES album_submissions (id) ON DELETE CASCADE,
  PRIMARY KEY (list_id, position),
  UNIQUE (list_id, album_slug),
  UNIQUE (list_id, submission_id),
  CHECK ((album_slug IS NULL) <> (submission_id IS NULL))
);
CREATE INDEX idx_list_items_submission ON list_items (submission_id);

CREATE TABLE community_snapshot (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  ranks_json    TEXT NOT NULL,                 -- JSON array of album slugs, best first (max 100)
  ballot_count  INTEGER NOT NULL,              -- number of eligible counted lists
  built_at      INTEGER NOT NULL
);
