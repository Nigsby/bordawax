"""Offline tests for scripts/bordawax_import/catalog.py (run: python3 -m unittest discover scripts/tests)."""

import copy
import json
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest
import zlib

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, os.path.dirname(HERE))

from bordawax_import.catalog import Catalog, title_alias  # noqa: E402
from bordawax_import.covers import image_info  # noqa: E402


def read(path, mode="r"):
    with open(path, mode, **({} if "b" in mode else {"encoding": "utf-8"})) as f:
        return f.read()


def png(width, height, pad=20_000):
    """A real PNG of the given size (padded so the byte-size check passes)."""
    raw = b"".join(b"\x00" + b"\x00\x00\x00" * width for _ in range(height))
    chunk = lambda kind, data: struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
    body = chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw))
    return b"\x89PNG\r\n\x1a\n" + body + chunk(b"tEXt", b"pad\x00" + b"x" * pad) + chunk(b"IEND", b"")


def make_plan(slug="test-album-test-artist", **entry_overrides):
    entry = {
        "artist": "Test Artist",
        "genre": "Rock",
        "label": "Test Records",
        "note": "A test album.",
        "title": "Test Album",
        "year": 1999,
    }
    entry.update(entry_overrides)
    data = png(640, 640)
    return {
        "submission_id": "sub1",
        "slug": slug,
        "entry": entry,
        "page": "Test Album",
        "wikipedia_year": 1999,
        "cover": {"data": data, "ext": ".png", "width": 640, "height": 640, "source": "test"},
        "tracks": {
            "slug": slug,
            "source": "wikipedia",
            "tracks": [
                {"number": 1, "title": "One", "duration": "3:00", "writer": "A Person", "credit": "Person"},
                {"number": 2, "title": "Two", "duration": "4:00", "writer": "A Person", "credit": "Person"},
            ],
            "personnel": {"musicians": [{"name": "A Person", "roles": "Vocals"}], "production": []},
        },
        "errors": [],
        "warnings": [],
    }


class CatalogTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        for sub in ("data/tracks", "assets/covers", "js"):
            os.makedirs(os.path.join(self.tmp, sub))
        for rel in ("data/albums.json", "js/art.js", "js/config.js"):
            shutil.copy(os.path.join(REPO, rel), os.path.join(self.tmp, rel))
        self.catalog = Catalog(self.tmp)

    def tearDown(self):
        shutil.rmtree(self.tmp)

    def test_genres_parsed_from_config(self):
        self.assertIn("R&B/Soul", self.catalog.genres)
        self.assertIn("Hip-Hop", self.catalog.genres)
        self.assertEqual(len(self.catalog.genres), 12)

    def test_valid_plan_passes(self):
        plan = make_plan()
        self.assertTrue(self.catalog.validate(plan), plan["errors"])

    def test_rejections(self):
        cases = {
            "existing slug": make_plan(slug="abbey-road-the-beatles"),
            "bad slug": make_plan(slug="Bad Slug!"),
            "unknown genre": make_plan(genre="Polka"),
            "missing label": make_plan(label=""),
            "missing note": make_plan(note=" "),
            "bad year": make_plan(year=1066),
            "cover key clash": make_plan(title="Abbey Road", artist="The Beatles"),
        }
        no_cover = make_plan(slug="no-cover")
        no_cover["cover"] = None
        cases["no cover"] = no_cover
        tiny = make_plan(slug="tiny-cover")
        tiny["cover"] = {**tiny["cover"], "width": 120, "height": 120}
        cases["tiny cover"] = tiny
        no_tracks = make_plan(slug="no-tracks")
        no_tracks["tracks"]["tracks"] = []
        cases["no tracks"] = no_tracks
        for name, plan in cases.items():
            with self.subTest(name):
                self.assertFalse(self.catalog.validate(plan), f"{name} should be rejected")
                self.assertTrue(plan["errors"])

    def test_repeated_track_title_is_a_warning(self):
        plan = make_plan(slug="dupe-tracks")
        plan["tracks"]["tracks"][1]["title"] = "One"
        self.assertTrue(self.catalog.validate(plan), plan["errors"])
        self.assertTrue(any("repeated track titles" in w for w in plan["warnings"]))

    def test_warnings_do_not_block(self):
        plan = make_plan()
        plan["tracks"]["tracks"][0]["writer"] = ""
        plan["tracks"]["personnel"] = {"musicians": [], "production": []}
        self.assertTrue(self.catalog.validate(plan))
        self.assertTrue(any("writers" in w for w in plan["warnings"]))
        self.assertTrue(any("personnel" in w for w in plan["warnings"]))

    def test_write_updates_every_file(self):
        before = copy.deepcopy(self.catalog.albums)
        plan = make_plan()
        self.catalog.validate(plan)
        written = self.catalog.write([plan])
        self.assertIn("data/albums.json", written)
        self.assertIn("js/art.js", written)

        albums = json.loads(read(os.path.join(self.tmp, "data/albums.json")))["albums"]
        self.assertEqual(set(albums) - set(before), {"test-album-test-artist"})
        self.assertEqual(albums["test-album-test-artist"]["genre"], "Rock")
        for slug in before:  # existing albums untouched
            self.assertEqual(albums[slug], before[slug])

        track = json.loads(read(os.path.join(self.tmp, "data/tracks/test-album-test-artist.json")))
        self.assertEqual(track["source"], "wikipedia")
        self.assertEqual(len(track["tracks"]), 2)
        self.assertEqual(image_info(read(os.path.join(self.tmp, "assets/covers/test-album-test-artist.png"), "rb"))[1], 640)

        art = read(os.path.join(self.tmp, "js/art.js"))
        self.assertIn('[normKey("Test Album Test Artist")]: "./assets/covers/test-album-test-artist.png",', art)
        self.assertIn('  "test-album-test-artist",\n]);', art)
        self.assertIn('  "test-album": "test-album-test-artist",\n};', art)

    def test_written_art_js_is_valid_javascript(self):
        plan = make_plan(title='Who\'s "Next" & More', slug="whos-next-and-more-test-artist")
        self.catalog.validate(plan)
        self.catalog.write([plan])
        result = subprocess.run(["node", "--check", os.path.join(self.tmp, "js/art.js")], capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_albums_json_format_is_preserved(self):
        # Writing uses indent=2 + sorted keys, which reproduces the committed file byte for byte.
        original = read(os.path.join(REPO, "data/albums.json"))
        rewritten = json.dumps(self.catalog.albums_doc, indent=2, ensure_ascii=False, sort_keys=True) + "\n"
        self.assertEqual(rewritten, original)

    def test_alias_skips_existing_titles(self):
        self.assertEqual(title_alias("OK Computer"), "ok-computer")
        plan = make_plan(slug="abbey-road-someone-else", title="Abbey Road", artist="Someone Else")
        self.catalog.validate(plan)
        art = self.catalog.updated_art_js([plan])
        self.assertEqual(art.count('"abbey-road": '), 1)  # existing alias not duplicated


class CoverTitleTests(unittest.TestCase):
    def test_live_and_edition_suffixes_match_original_title(self):
        from bordawax_import.covers import _title_ok
        self.assertTrue(_title_ok("At San Quentin (Live)", "At San Quentin"))
        self.assertTrue(_title_ok("Abbey Road (Remastered)", "Abbey Road"))
        self.assertFalse(_title_ok("At San Quentin (Legacy Edition) [Live]", "At San Quentin"))
        self.assertFalse(_title_ok("At Folsom Prison (Live)", "At San Quentin"))


class ImageInfoTests(unittest.TestCase):
    def test_png_dimensions(self):
        self.assertEqual(image_info(png(321, 123, pad=0)), (".png", 321, 123))

    def test_real_jpeg_cover(self):
        path = os.path.join(REPO, "assets/covers/abbey-road-the-beatles.jpg")
        ext, w, h = image_info(read(path, "rb"))
        self.assertEqual(ext, ".jpg")
        self.assertGreater(w, 0)
        self.assertGreater(h, 0)

    def test_not_an_image(self):
        self.assertEqual(image_info(b"<html>nope</html>"), (None, 0, 0))


if __name__ == "__main__":
    unittest.main()
