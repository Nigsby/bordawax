-- Audit trail for Admin → Albums: one row per edit, cover/thumbnail change, hide,
-- unhide or delete. before_json is the full albums row before the change (so a
-- deleted album can be recreated), changes_json what was sent. Additive only: one new
-- table, nothing existing changes, so it's safe to apply before the deploy that
-- writes to it (and that deploy needs it). Timestamps are Unix epoch milliseconds.

CREATE TABLE album_edits (
  id            INTEGER PRIMARY KEY,
  slug          TEXT NOT NULL,                 -- albums.slug (no foreign key: rows outlive deletes)
  admin_id      TEXT,                          -- users.id of the admin
  action        TEXT NOT NULL CHECK (action IN ('update', 'cover', 'thumb', 'hide', 'unhide', 'delete')),
  before_json   TEXT,
  changes_json  TEXT,
  created_at    INTEGER NOT NULL
);

CREATE INDEX idx_album_edits_slug ON album_edits (slug, id);
