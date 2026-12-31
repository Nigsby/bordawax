-- Wikipedia's genres for an album (its infobox "genre" field), as a JSON array of display
-- names in Wikipedia's order, e.g. ["Folk rock", "Blues rock"]: shown as tags under the
-- album's broad site genre. NULL = not looked up yet.
ALTER TABLE albums ADD COLUMN subgenres_json TEXT;
