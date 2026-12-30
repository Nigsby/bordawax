-- The Apple (iTunes) album match found in the admin's browser when the import was started:
-- JSON { appleId, artworkUrl, source } or { error }, or NULL to let the importer search itself.
-- Apple answers 403 to Cloudflare's servers, so the Worker can't search iTunes directly.
ALTER TABLE import_jobs ADD COLUMN apple_json TEXT;
