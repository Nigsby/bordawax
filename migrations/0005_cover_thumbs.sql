-- Small cover thumbnails (250 px, R2 key like cover_key) for the archive grid, tables and
-- list pages. Additive: one nullable column, so it's safe to apply before the deploy that
-- reads it. NULL means "no thumbnail yet": readers fall back to the full cover.

ALTER TABLE albums ADD COLUMN thumb_key TEXT;
