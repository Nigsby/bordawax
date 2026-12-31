-- A user's record collection: albums they own and albums they want. Unlike lists these
-- aren't rankings (no order, no 100-album limit) and never count towards the Community
-- ranking. An album is in at most one of the two (owning it takes it off the wish list).
CREATE TABLE collection_items (
  user_id     TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  album_slug  TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('owned', 'wanted')),
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (user_id, album_slug)
);
CREATE INDEX idx_collection_items_user_kind ON collection_items (user_id, kind, created_at);
