-- The album catalogue moves from data/albums.json + data/tracks/*.json into D1, with
-- covers in R2 (bucket bordawax-covers), so albums can be imported from the admin
-- page without a commit or deploy. Additive only: two new tables, nothing existing
-- is rebuilt and nothing references the existing tables, so this is safe to apply
-- before the deploy that reads it (the Worker falls back to the static files while
-- `albums` is empty). Timestamps are Unix epoch milliseconds.

CREATE TABLE albums (
  slug            TEXT PRIMARY KEY,
  title           TEXT NOT NULL,
  artist          TEXT NOT NULL,
  year            INTEGER,
  genre           TEXT,
  label           TEXT,
  note            TEXT,
  cover_key       TEXT,                          -- R2 key "covers/<sha256-16-hex>.<ext>", or NULL
  cover_width     INTEGER,
  cover_height    INTEGER,
  cover_source    TEXT,                          -- where the cover came from (iTunes, Wikipedia, assets/covers/...)
  tracks_json     TEXT NOT NULL DEFAULT '[]',    -- the "tracks" array of a data/tracks/<slug>.json file
  personnel_json  TEXT,                          -- its "personnel" object ({ musicians, production }), or NULL
  track_source    TEXT,                          -- its "source": 'canonical' (hand-checked) or 'wikipedia'
  hidden          INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1)),
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);

CREATE INDEX idx_albums_artist ON albums (lower(artist));

-- One row per import attempt chain of an approved submission (run by the queue consumer).
CREATE TABLE import_jobs (
  id             INTEGER PRIMARY KEY,
  submission_id  TEXT NOT NULL,                  -- album_submissions.id (no foreign key: additive migration)
  slug           TEXT NOT NULL,
  status         TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed')),
  attempts       INTEGER NOT NULL DEFAULT 0,
  error          TEXT,
  warnings_json  TEXT,
  created_by     TEXT,                           -- admin user id
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL,
  finished_at    INTEGER
);

CREATE INDEX idx_import_jobs_status ON import_jobs (status);
CREATE INDEX idx_import_jobs_submission ON import_jobs (submission_id, id);
