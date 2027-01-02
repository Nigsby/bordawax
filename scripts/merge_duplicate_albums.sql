-- One-off (2 Jan 2027): Doggystyle and Doolittle were each in the catalogue twice, once from the
-- source lists and once from a member submission under another artist spelling. Keep the source
-- lists' rows, move the member list entries onto them, and drop the copies. The album page
-- redirects the old addresses (MERGED_SLUGS in src/pages/album.js).
-- Run: npx wrangler d1 execute bordawax --remote --file scripts/merge_duplicate_albums.sql

-- Doggystyle was released under the name Snoop Doggy Dogg.
INSERT INTO album_edits (slug, admin_id, action, before_json, changes_json, created_at)
  SELECT slug, NULL, 'update', json_object('artist', artist), json_object('artist', 'Snoop Doggy Dogg'), unixepoch() * 1000
  FROM albums WHERE slug = 'doggystyle-snoop-dogg' AND artist <> 'Snoop Doggy Dogg';
UPDATE albums SET artist = 'Snoop Doggy Dogg', updated_at = unixepoch() * 1000 WHERE slug = 'doggystyle-snoop-dogg';

-- Member lists: point the copies at the kept rows (unless a list already has the kept album).
UPDATE list_items SET album_slug = 'doggystyle-snoop-dogg'
  WHERE album_slug = 'doggystyle-snoop-doggy-dogg'
    AND list_id NOT IN (SELECT list_id FROM list_items WHERE album_slug = 'doggystyle-snoop-dogg');
UPDATE list_items SET album_slug = 'doolittle-pixies'
  WHERE album_slug = 'doolittle-the-pixies'
    AND list_id NOT IN (SELECT list_id FROM list_items WHERE album_slug = 'doolittle-pixies');

-- Anything else that named the copies.
UPDATE OR IGNORE comments SET album_slug = 'doggystyle-snoop-dogg' WHERE album_slug = 'doggystyle-snoop-doggy-dogg';
UPDATE OR IGNORE comments SET album_slug = 'doolittle-pixies' WHERE album_slug = 'doolittle-the-pixies';
UPDATE OR IGNORE collection_items SET album_slug = 'doggystyle-snoop-dogg' WHERE album_slug = 'doggystyle-snoop-doggy-dogg';
UPDATE OR IGNORE collection_items SET album_slug = 'doolittle-pixies' WHERE album_slug = 'doolittle-the-pixies';

-- Drop the copies, logging each as an admin delete.
INSERT INTO album_edits (slug, admin_id, action, before_json, changes_json, created_at)
  SELECT slug, NULL, 'delete', json_object('title', title, 'artist', artist, 'mergedInto', CASE slug WHEN 'doggystyle-snoop-doggy-dogg' THEN 'doggystyle-snoop-dogg' ELSE 'doolittle-pixies' END), NULL, unixepoch() * 1000
  FROM albums WHERE slug IN ('doggystyle-snoop-doggy-dogg', 'doolittle-the-pixies');
DELETE FROM list_items WHERE album_slug IN ('doggystyle-snoop-doggy-dogg', 'doolittle-the-pixies');
DELETE FROM collection_items WHERE album_slug IN ('doggystyle-snoop-doggy-dogg', 'doolittle-the-pixies');
DELETE FROM albums WHERE slug IN ('doggystyle-snoop-doggy-dogg', 'doolittle-the-pixies');
