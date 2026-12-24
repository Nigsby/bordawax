"""Catalogue validation and writing: albums.json, covers, track files and js/art.js.

Every album is fully prepared and validated in memory first. Albums with errors are
skipped entirely; nothing is written for them. Warnings are reported but don't block.
"""

import datetime
import json
import os
import re

SLUG_RE = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
MIN_COVER_PX = 300
MIN_COVER_BYTES = 10_000
MAX_TRACKS_BEFORE_WARNING = 40
WIKI_MARKUP = re.compile(r"\[\[|\]\]|\{\{|\}\}|(?:^|\s)\*\s|\|")


def norm_key(text):
    """Python twin of normKey() in js/config.js (lower-case, strip non a-z0-9)."""
    return re.sub(r"[^a-z0-9]", "", str(text).lower())


def title_alias(title):
    """Title-only alias used in TRACK_SLUG_ALIASES (e.g. "ok-computer")."""
    raw = str(title).lower().replace("'", "").replace("&", "and")
    return re.sub(r"[^a-z0-9]+", "-", raw).strip("-")


class Catalog:
    """Reads and writes the repo's catalogue files."""

    def __init__(self, repo):
        self.repo = repo
        self.albums_path = os.path.join(repo, "data", "albums.json")
        self.art_path = os.path.join(repo, "js", "art.js")
        self.config_path = os.path.join(repo, "js", "config.js")
        with open(self.albums_path, encoding="utf-8") as f:
            self.albums_doc = json.load(f)
        with open(self.art_path, encoding="utf-8") as f:
            self.art_js = f.read()
        with open(self.config_path, encoding="utf-8") as f:
            config = f.read()
        block = config[config.index("export const GENRE_STYLES = {") : config.index("\n};", config.index("export const GENRE_STYLES = {"))]
        self.genres = set(re.findall(r'^\s{2}"?([A-Za-z&/\- ]+?)"?:\s*\{', block, re.M))
        self.cover_keys = {norm_key(label) for label in re.findall(r'\[normKey\("((?:[^"\\]|\\.)*)"\)\]', self.art_js)}
        aliases = self._block("const TRACK_SLUG_ALIASES = {", "\n};")
        self.aliases = set(re.findall(r'^\s+"([^"]+)":', aliases, re.M))

    @property
    def albums(self):
        return self.albums_doc["albums"]

    def _block(self, start, end):
        a = self.art_js.index(start)
        return self.art_js[a : self.art_js.index(end, a)]

    # ------------------------------------------------------------------ validate

    def validate(self, plan):
        """Fills plan["errors"] / plan["warnings"]. Returns True when importable."""
        errors, warnings = plan["errors"], plan["warnings"]
        entry, slug = plan["entry"], plan["slug"]

        if not SLUG_RE.match(slug or ""):
            errors.append(f"invalid slug {slug!r}")
        if slug in self.albums:
            errors.append(f"{slug} is already in albums.json")
        for field in ("title", "artist", "genre", "label", "note"):
            if not str(entry.get(field) or "").strip():
                errors.append(f"missing {field}")
        if entry.get("genre") and entry["genre"] not in self.genres:
            errors.append(f"genre {entry['genre']!r} is not one of {sorted(self.genres)}")
        this_year = datetime.date.today().year
        if not isinstance(entry.get("year"), int) or not 1900 <= entry["year"] <= this_year + 1:
            errors.append(f"year looks wrong: {entry.get('year')!r}")
        if norm_key(f"{entry.get('title', '')} {entry.get('artist', '')}") in self.cover_keys:
            errors.append("title + artist collides with an existing cover key in js/art.js")

        cover = plan["cover"]
        if not cover:
            errors.append("no usable cover found (iTunes or Wikipedia)")
        else:
            if len(cover["data"]) < MIN_COVER_BYTES:
                errors.append(f"cover is only {len(cover['data'])} bytes")
            if min(cover["width"], cover["height"]) < MIN_COVER_PX:
                errors.append(f"cover is too small ({cover['width']}x{cover['height']}, need {MIN_COVER_PX}px)")
            elif min(cover["width"], cover["height"]) < 600:
                warnings.append(f"cover is low resolution ({cover['width']}x{cover['height']})")

        tracks = plan["tracks"]["tracks"]
        if not tracks:
            errors.append("no track listing found on Wikipedia")
        else:
            titles = [t["title"].strip().lower() for t in tracks]
            if any(not t for t in titles):
                errors.append("a track has no title")
            dupes = sorted({t for t in titles if titles.count(t) > 1})
            if dupes:
                # A warning, not an error: some originals repeat a song (e.g. "San Quentin" on At San Quentin).
                warnings.append(f"repeated track titles, check no bonus tracks were included: {', '.join(dupes)}")
            markup = sorted(
                {
                    f"track {tr['number']} {field}"
                    for tr in tracks
                    for field in ("title", "writer", "credit")
                    if WIKI_MARKUP.search(tr.get(field) or "")
                }
            )
            if markup:
                errors.append(f"leftover wiki markup in {', '.join(markup[:5])}")
            if len(tracks) > MAX_TRACKS_BEFORE_WARNING:
                warnings.append(f"{len(tracks)} tracks: check no deluxe/bonus discs were included")
            missing_writer = [t["number"] for t in tracks if not t["writer"]]
            missing_duration = [t["number"] for t in tracks if not t["duration"]]
            if missing_writer:
                warnings.append(f"missing writers on tracks {missing_writer}")
            if missing_duration:
                warnings.append(f"missing durations on tracks {missing_duration}")
        personnel = plan["tracks"]["personnel"]
        bad_people = [
            p["name"] for group in ("musicians", "production") for p in personnel[group]
            if WIKI_MARKUP.search(p.get("name", "") + " " + p.get("roles", ""))
        ]
        if bad_people:
            errors.append(f"leftover wiki markup in personnel: {', '.join(bad_people[:5])}")
        if not personnel["musicians"] and not personnel["production"]:
            warnings.append("no personnel found")
        if plan.get("wikipedia_year") and entry.get("year") and abs(plan["wikipedia_year"] - entry["year"]) > 1:
            warnings.append(f"submitted year {entry['year']} differs from Wikipedia's {plan['wikipedia_year']}")
        return not errors

    # --------------------------------------------------------------------- write

    def cover_relpath(self, plan):
        return f"assets/covers/{plan['slug']}{plan['cover']['ext']}"

    def track_relpath(self, plan):
        return f"data/tracks/{plan['slug']}.json"

    def write(self, plans):
        """Writes covers, track files, albums.json and js/art.js for valid plans."""
        if not plans:
            return []
        written = []
        for plan in plans:
            cover_path = os.path.join(self.repo, self.cover_relpath(plan))
            with open(cover_path, "wb") as f:
                f.write(plan["cover"]["data"])
            track_path = os.path.join(self.repo, self.track_relpath(plan))
            with open(track_path, "w", encoding="utf-8") as f:
                f.write(json.dumps(plan["tracks"], indent=2, ensure_ascii=False) + "\n")
            self.albums[plan["slug"]] = plan["entry"]
            written += [self.cover_relpath(plan), self.track_relpath(plan)]

        self.albums_doc["updated"] = datetime.date.today().isoformat()
        with open(self.albums_path, "w", encoding="utf-8") as f:
            f.write(json.dumps(self.albums_doc, indent=2, ensure_ascii=False, sort_keys=True) + "\n")
        written.append("data/albums.json")

        self.art_js = self.updated_art_js(plans)
        with open(self.art_path, "w", encoding="utf-8") as f:
            f.write(self.art_js)
        written.append("js/art.js")
        return written

    def updated_art_js(self, plans):
        """Returns js/art.js with cover, TRACK_SLUGS and alias entries added for each plan."""

        def append_entries(text, start, lines):
            # Insert just before the block's closing line ("};" or "]);"), i.e. as its last entries.
            a = text.index(start)
            close = re.compile(r"^(?:\}|\]\));?\s*$", re.M).search(text, a)
            return text[: close.start()] + "".join(lines) + text[close.start() :]

        covers = [
            f'  [normKey({json.dumps(p["entry"]["title"] + " " + p["entry"]["artist"], ensure_ascii=False)})]: "./{self.cover_relpath(p)}",\n'
            for p in plans
        ]
        slugs = [f'  "{p["slug"]}",\n' for p in plans]
        taken = set(self.aliases) | set(self.albums)
        aliases = []
        for p in plans:
            alias = title_alias(p["entry"]["title"])
            if alias and alias != p["slug"] and alias not in taken:
                aliases.append(f'  "{alias}": "{p["slug"]}",\n')
                taken.add(alias)

        src = append_entries(self.art_js, "export const VERIFIED_ORIGINAL_COVERS = {", covers)
        src = append_entries(src, "const TRACK_SLUGS = new Set([", slugs)
        src = append_entries(src, "const TRACK_SLUG_ALIASES = {", aliases)
        return src
