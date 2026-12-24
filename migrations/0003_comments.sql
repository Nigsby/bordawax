-- Public album comments, user reports and per-user comment blocking.
-- Only creates tables and adds a column: nothing existing is rebuilt, so no
-- foreign-key cascades can fire (see the notes at the top of 0002).
-- album_slug is validated against data/albums.json in code, not by a foreign key.

CREATE TABLE comments (
  id             TEXT PRIMARY KEY,
  album_slug     TEXT NOT NULL,
  user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body           TEXT NOT NULL,
  created_at     INTEGER NOT NULL,
  deleted_at     INTEGER,                       -- soft delete (by the author or an admin)
  deleted_by     TEXT,                          -- user id of whoever deleted it
  delete_reason  TEXT,                          -- admin removals only
  report_count   INTEGER NOT NULL DEFAULT 0,    -- hidden from the public at >= 3 until reviewed
  reviewed_at    INTEGER                        -- set when an admin restores; auto-hide no longer applies
);

CREATE INDEX idx_comments_album ON comments (album_slug, created_at);
CREATE INDEX idx_comments_user ON comments (user_id, created_at);
CREATE INDEX idx_comments_reported ON comments (report_count) WHERE report_count > 0;

-- One report per user per comment.
CREATE TABLE comment_reports (
  comment_id  TEXT NOT NULL REFERENCES comments(id) ON DELETE CASCADE,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reason      TEXT,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (comment_id, user_id)
);

CREATE INDEX idx_comment_reports_user ON comment_reports (user_id);

ALTER TABLE users ADD COLUMN comments_blocked INTEGER NOT NULL DEFAULT 0;
