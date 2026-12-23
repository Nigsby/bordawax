"""Offline tests for the Wikipedia parsing fixes (run: python3 -m unittest discover scripts/tests)."""

import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from bordawax_import import wikipedia as w  # noqa: E402


class CleanTests(unittest.TestCase):
    def test_bulleted_flatlist_becomes_comma_list(self):
        raw = "{{flatlist|\n* [[Jeff Buckley]]\n* [[Gary Lucas]]\n}}"
        self.assertEqual(w.clean(raw), "Jeff Buckley, Gary Lucas")

    def test_pipe_separated_hlist_still_works(self):
        self.assertEqual(w.clean("{{hlist|[[Steve Porcaro]]|[[John Bettis]]}}"), "Steve Porcaro, John Bettis")

    def test_piped_link_keeps_label(self):
        self.assertEqual(w.clean("[[MF Doom|Daniel Dumile]]"), "Daniel Dumile")


class CreditLineTests(unittest.TestCase):
    def test_link_with_abbreviation_is_not_cut_short(self):
        text = (
            "==Track listing==\n"
            "All tracks written by [[MF Doom|Daniel Dumile]] and [[Madlib|Otis Jackson Jr.]], "
            "except where noted; all tracks produced by [[Madlib]].\n"
        )
        self.assertEqual(w.all_writing_line(text), "Daniel Dumile and Otis Jackson Jr.")

    def test_plain_sentence(self):
        text = "All songs written by [[Noel Gallagher]].\n"
        self.assertEqual(w.all_writing_line(text), "Noel Gallagher")

    def test_lyrics_and_music_lines(self):
        text = "All lyrics written by [[Roger Waters]]; all music composed by Pink Floyd.\n"
        self.assertEqual(w.lyrics_line(text), "Roger Waters")
        self.assertEqual(w.music_line(text), "Pink Floyd")

    def test_no_credit_line(self):
        self.assertEqual(w.all_writing_line("==Track listing==\n# \"Song\" – 3:00\n"), "")


class NameTests(unittest.TestCase):
    def test_surname_ignores_suffixes(self):
        self.assertEqual(w.surname("Otis Jackson Jr."), "Jackson")
        self.assertEqual(w.surname("William Roberts II"), "Roberts")
        self.assertEqual(w.surname("Prince"), "Prince")

    def test_credit_and_expansion_with_suffix(self):
        tracks = w.expand_writers(
            [
                {"number": 1, "title": "A", "duration": "", "writer": "Daniel Dumile, Otis Jackson Jr.", "credit": ""},
                {"number": 2, "title": "B", "duration": "", "writer": "Dumile, Jackson", "credit": ""},
            ]
        )
        self.assertEqual(tracks[0]["credit"], "Dumile–Jackson")
        self.assertEqual(tracks[1]["writer"], "Daniel Dumile, Otis Jackson Jr.")


class TracklistTests(unittest.TestCase):
    def test_template_skips_bonus_section(self):
        text = (
            "==Track listing==\n"
            "{{Track listing\n| headline = Side one\n| all_writing = [[Noel Gallagher]]\n"
            "| title1 = [[Rock 'n' Roll Star]]\n| length1 = 5:22\n| title2 = Shakermaker\n| length2 = 5:08\n}}\n"
            "{{Track listing\n| headline = Japanese edition bonus tracks\n| title1 = Sad Song\n| length1 = 4:29\n}}\n"
        )
        tracks = w.parse_tracklists(text, "")
        self.assertEqual([t["title"] for t in tracks], ["Rock 'n' Roll Star", "Shakermaker"])
        self.assertEqual(tracks[0]["writer"], "Noel Gallagher")

    def test_flatlist_writer_field(self):
        text = (
            "==Track listing==\n"
            "{{Track listing\n| title1 = Mojo Pin\n| writer1 = {{flatlist|\n* [[Jeff Buckley]]\n* [[Gary Lucas]]\n}}\n"
            "| length1 = 5:42\n}}\n"
        )
        tracks = w.parse_tracklists(text, "")
        self.assertEqual(tracks[0]["writer"], "Jeff Buckley, Gary Lucas")
        self.assertEqual(tracks[0]["credit"], "Buckley–Lucas")


if __name__ == "__main__":
    unittest.main()
