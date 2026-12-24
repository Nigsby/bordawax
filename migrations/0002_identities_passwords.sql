-- Multiple sign-in methods per account: OAuth identities (Google, GitHub,
-- Facebook, dev) move to their own table, users gain an optional password
-- and a verified-email flag, and single-use email tokens back sign-up
-- confirmation and password resets.
--
-- Rebuilding `users` safely on D1 (foreign_keys cannot be switched off):
--   * `PRAGMA defer_foreign_keys = on` only postpones FK *checks*; it does NOT
--     stop ON DELETE CASCADE, and DROP TABLE performs an implicit DELETE. So
--     dropping (or rename-then-dropping) the original `users` would wipe every
--     session, list, list item and submission. `legacy_alter_table` is not
--     honoured either: renaming `users` rewrites the children's REFERENCES.
--   * Instead, new copies of `users` AND of every table that references it
--     (directly or via lists/submissions) are built first, pointing at each
--     other. The old tables are then dropped leaf-first, so by the time the old
--     `users` is dropped nothing references it and nothing cascades.
--   * Finally the `*_new` tables are renamed into place; ALTER TABLE RENAME
--     rewrites the REFERENCES clauses in the other new tables to match.
-- Verified locally: every row count except `users` columns is unchanged and
-- `PRAGMA foreign_key_check` is empty afterwards.

PRAGMA defer_foreign_keys = on;

-- 1. New tables ---------------------------------------------------------------

CREATE TABLE users_new (
  id              TEXT PRIMARY KEY,
  handle          TEXT NOT NULL UNIQUE,          -- used in public list URLs: /u/:handle/:slug
  name            TEXT NOT NULL,
  email           TEXT,                          -- lower-cased and trimmed
  email_verified  INTEGER NOT NULL DEFAULT 0 CHECK (email_verified IN (0, 1)),
  avatar_url      TEXT,
  password_hash   TEXT,                          -- pbkdf2-sha256$iterations$salt$hash (peppered), or NULL
  is_admin        INTEGER NOT NULL DEFAULT 0 CHECK (is_admin IN (0, 1)),
  created_at      INTEGER NOT NULL
);

-- One row per external sign-in method; a user may have several.
CREATE TABLE identities (
  provider     TEXT NOT NULL CHECK (provider IN ('google', 'github', 'facebook', 'dev')),
  provider_id  TEXT NOT NULL,
  user_id      TEXT NOT NULL REFERENCES users_new (id) ON DELETE CASCADE,
  email        TEXT,
  created_at   INTEGER NOT NULL,
  PRIMARY KEY (provider, provider_id)
);

CREATE TABLE sessions_new (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users_new (id) ON DELETE CASCADE,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL
);

CREATE TABLE lists_new (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users_new (id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  slug        TEXT NOT NULL,
  visibility  TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'unlisted', 'public')),
  is_counted  INTEGER NOT NULL DEFAULT 0 CHECK (is_counted IN (0, 1)),
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  UNIQUE (user_id, slug)
);

CREATE TABLE album_submissions_new (
  id             TEXT PRIMARY KEY,
  submitted_by   TEXT NOT NULL REFERENCES users_new (id) ON DELETE CASCADE,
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

CREATE TABLE list_items_new (
  list_id        TEXT NOT NULL REFERENCES lists_new (id) ON DELETE CASCADE,
  position       INTEGER NOT NULL CHECK (position BETWEEN 1 AND 100),
  album_slug     TEXT,
  submission_id  TEXT REFERENCES album_submissions_new (id) ON DELETE CASCADE,
  PRIMARY KEY (list_id, position),
  UNIQUE (list_id, album_slug),
  UNIQUE (list_id, submission_id),
  CHECK ((album_slug IS NULL) <> (submission_id IS NULL))
);

-- Single-use email links. Only a SHA-256 hash of the token is stored.
-- 'verify': a pending sign-up (no user exists yet; name + password hash wait here).
-- 'reset':  a password reset for an existing user.
CREATE TABLE email_tokens (
  id             TEXT PRIMARY KEY,
  purpose        TEXT NOT NULL CHECK (purpose IN ('verify', 'reset')),
  email          TEXT NOT NULL,
  user_id        TEXT REFERENCES users_new (id) ON DELETE CASCADE,
  name           TEXT,
  password_hash  TEXT,
  created_at     INTEGER NOT NULL,
  expires_at     INTEGER NOT NULL
);

-- 2. Copy data ----------------------------------------------------------------

-- Google/GitHub only ever stored provider-verified emails; dev users had none.
-- If two existing accounts share an email, only the oldest is marked verified
-- (the unique index below would otherwise abort the migration).
INSERT INTO users_new (id, handle, name, email, email_verified, avatar_url, password_hash, is_admin, created_at)
SELECT id, handle, name, email_norm,
       CASE WHEN provider IN ('google', 'github') AND email_norm IS NOT NULL AND rn = 1 THEN 1 ELSE 0 END,
       avatar_url, NULL, is_admin, created_at
  FROM (SELECT id, provider, handle, name, avatar_url, is_admin, created_at,
               NULLIF(lower(trim(email)), '') AS email_norm,
               ROW_NUMBER() OVER (PARTITION BY NULLIF(lower(trim(email)), '') ORDER BY created_at, id) AS rn
          FROM users);

INSERT INTO identities (provider, provider_id, user_id, email, created_at)
SELECT provider, provider_id, id, NULLIF(lower(trim(email)), ''), created_at FROM users;

INSERT INTO sessions_new SELECT id, user_id, created_at, expires_at FROM sessions;
INSERT INTO lists_new SELECT id, user_id, title, slug, visibility, is_counted, created_at, updated_at FROM lists;
INSERT INTO album_submissions_new
SELECT id, submitted_by, title, artist, year, notes, status, album_slug, genre, label, note,
       reject_reason, created_at, reviewed_at, imported_at
  FROM album_submissions;
INSERT INTO list_items_new SELECT list_id, position, album_slug, submission_id FROM list_items;

-- 3. Drop the old tables leaf-first (nothing references them by the end) ------

DROP TABLE list_items;
DROP TABLE lists;
DROP TABLE album_submissions;
DROP TABLE sessions;
DROP TABLE users;

-- 4. Rename into place (REFERENCES in the new tables follow the renames) -------

ALTER TABLE users_new RENAME TO users;
ALTER TABLE sessions_new RENAME TO sessions;
ALTER TABLE lists_new RENAME TO lists;
ALTER TABLE album_submissions_new RENAME TO album_submissions;
ALTER TABLE list_items_new RENAME TO list_items;

-- 5. Indexes (the originals were dropped with their tables) -------------------

-- One account per verified email address.
CREATE UNIQUE INDEX idx_users_verified_email ON users (email) WHERE email_verified = 1;
CREATE INDEX idx_users_email ON users (email);
CREATE INDEX idx_identities_user ON identities (user_id);
CREATE INDEX idx_sessions_user ON sessions (user_id);
CREATE INDEX idx_sessions_expires ON sessions (expires_at);
-- Each user can have many lists but only one counted towards the Community ranking.
CREATE UNIQUE INDEX idx_lists_one_counted_per_user ON lists (user_id) WHERE is_counted = 1;
CREATE INDEX idx_lists_counted ON lists (is_counted);
CREATE INDEX idx_submissions_status ON album_submissions (status);
CREATE INDEX idx_submissions_user ON album_submissions (submitted_by);
CREATE UNIQUE INDEX idx_submissions_slug ON album_submissions (album_slug) WHERE album_slug IS NOT NULL;
CREATE INDEX idx_list_items_submission ON list_items (submission_id);
CREATE INDEX idx_email_tokens_expires ON email_tokens (expires_at);
CREATE INDEX idx_email_tokens_user ON email_tokens (user_id);

-- 6. OAuth state for the "connect another provider" flow ----------------------

ALTER TABLE oauth_states ADD COLUMN link_user_id TEXT;
CREATE INDEX idx_oauth_states_created ON oauth_states (created_at);
