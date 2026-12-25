import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { GENRE_STYLES, normKey } from "../js/config.js";
import { thumbUrl, titleOk } from "../src/importer/covers.js";
import { imageInfo } from "../src/importer/image.js";
import { validatePlan } from "../src/importer/validate.js";
import * as w from "../src/importer/wikipedia.js";
import { png } from "./helpers/d1.mjs";

// Node ports of scripts/tests/test_wikipedia.py and the validation/image tests in
// scripts/tests/test_catalog.py, plus real Wikipedia pages (tests/fixtures/wikipedia)
// parsed into exactly the committed data/tracks files.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const albums = JSON.parse(fs.readFileSync(path.join(root, "data/albums.json"), "utf8")).albums;


// --- test_wikipedia.py ---

test("clean: bulleted flatlist becomes a comma list", () => {
  assert.equal(w.clean("{{flatlist|\n* [[Jeff Buckley]]\n* [[Gary Lucas]]\n}}"), "Jeff Buckley, Gary Lucas");
});

test("clean: pipe-separated hlist still works", () => {
  assert.equal(w.clean("{{hlist|[[Steve Porcaro]]|[[John Bettis]]}}"), "Steve Porcaro, John Bettis");
});

test("clean: piped link keeps its label", () => {
  assert.equal(w.clean("[[MF Doom|Daniel Dumile]]"), "Daniel Dumile");
});

test("credit line: a link with an abbreviation is not cut short", () => {
  const text =
    "==Track listing==\nAll tracks written by [[MF Doom|Daniel Dumile]] and [[Madlib|Otis Jackson Jr.]], " +
    "except where noted; all tracks produced by [[Madlib]].\n";
  assert.equal(w.allWritingLine(text), "Daniel Dumile and Otis Jackson Jr.");
});

test("credit line: plain sentence", () => {
  assert.equal(w.allWritingLine("All songs written by [[Noel Gallagher]].\n"), "Noel Gallagher");
});

test("credit line: lyrics and music lines", () => {
  const text = "All lyrics written by [[Roger Waters]]; all music composed by Pink Floyd.\n";
  assert.equal(w.lyricsLine(text), "Roger Waters");
  assert.equal(w.musicLine(text), "Pink Floyd");
});

test("credit line: none", () => {
  assert.equal(w.allWritingLine('==Track listing==\n# "Song" – 3:00\n'), "");
});

test("surname ignores suffixes", () => {
  assert.equal(w.surname("Otis Jackson Jr."), "Jackson");
  assert.equal(w.surname("William Roberts II"), "Roberts");
  assert.equal(w.surname("Prince"), "Prince");
});

test("credit and expansion with a suffix", () => {
  const tracks = w.expandWriters([
    { number: 1, title: "A", duration: "", writer: "Daniel Dumile, Otis Jackson Jr.", credit: "" },
    { number: 2, title: "B", duration: "", writer: "Dumile, Jackson", credit: "" },
  ]);
  assert.equal(tracks[0].credit, "Dumile–Jackson");
  assert.equal(tracks[1].writer, "Daniel Dumile, Otis Jackson Jr.");
});

test("track listing template skips a bonus section", () => {
  const text =
    "==Track listing==\n" +
    "{{Track listing\n| headline = Side one\n| all_writing = [[Noel Gallagher]]\n" +
    "| title1 = [[Rock 'n' Roll Star]]\n| length1 = 5:22\n| title2 = Shakermaker\n| length2 = 5:08\n}}\n" +
    "{{Track listing\n| headline = Japanese edition bonus tracks\n| title1 = Sad Song\n| length1 = 4:29\n}}\n";
  const tracks = w.parseTracklists(text, "");
  assert.deepEqual(
    tracks.map((t) => t.title),
    ["Rock 'n' Roll Star", "Shakermaker"]
  );
  assert.equal(tracks[0].writer, "Noel Gallagher");
});

test("flatlist writer field", () => {
  const text =
    "==Track listing==\n" +
    "{{Track listing\n| title1 = Mojo Pin\n| writer1 = {{flatlist|\n* [[Jeff Buckley]]\n* [[Gary Lucas]]\n}}\n" +
    "| length1 = 5:42\n}}\n";
  const tracks = w.parseTracklists(text, "");
  assert.equal(tracks[0].writer, "Jeff Buckley, Gary Lucas");
  assert.equal(tracks[0].credit, "Buckley–Lucas");
});

test("Python-style word boundaries are Unicode-aware", () => {
  // "and" inside "Fernándezand" is not a word; JavaScript's ASCII \b would split it.
  assert.equal(w.surnameCredit("José Fernándezand, Ana Mía"), "Fernándezand–Mía");
});

// --- real pages: the parser reproduces the committed track files ---

for (const file of fs.readdirSync(path.join(root, "tests/fixtures/wikipedia"))) {
  const slug = file.replace(/\.wikitext$/, "");
  test(`parses the ${slug} Wikipedia page into its committed track file`, () => {
    const text = fs.readFileSync(path.join(root, "tests/fixtures/wikipedia", file), "utf8");
    const expected = JSON.parse(fs.readFileSync(path.join(root, `data/tracks/${slug}.json`), "utf8"));
    const dw = w.allWritingLine(text) || [...new Set([w.lyricsLine(text), w.musicLine(text)].filter(Boolean))].join(", ");
    let tracks = w.parseTracklists(text, dw);
    if (!tracks.length) tracks = w.parseNumbered(text, dw);
    const personnel = w.parsePersonnel(text) || { musicians: [], production: [] };
    tracks = w.expandWriters(tracks, [...personnel.musicians, ...personnel.production].map((p) => p.name));
    assert.deepEqual(
      tracks.map((t, i) => ({ number: i + 1, title: t.title, duration: t.duration, writer: t.writer, credit: t.credit || t.writer })),
      expected.tracks
    );
    assert.deepEqual(personnel, expected.personnel);
    assert.ok(w.releaseYear(text) >= 1900);
  });
}

// --- test_catalog.py (validation), against the catalogue in albums.json ---

const catalog = {
  slugs: new Set(Object.keys(albums)),
  titleKeys: new Set(Object.values(albums).map((a) => normKey(`${a.title} ${a.artist}`))),
  genres: new Set(Object.keys(GENRE_STYLES)),
};

function makePlan(slug = "test-album-test-artist", overrides = {}) {
  const entry = { artist: "Test Artist", genre: "Rock", label: "Test Records", note: "A test album.", title: "Test Album", year: 1999, ...overrides };
  return {
    submission_id: "sub1",
    slug,
    entry,
    page: "Test Album",
    wikipedia_year: 1999,
    cover: { data: png(640, 640), ext: ".png", width: 640, height: 640, source: "test" },
    tracks: {
      slug,
      source: "wikipedia",
      tracks: [
        { number: 1, title: "One", duration: "3:00", writer: "A Person", credit: "Person" },
        { number: 2, title: "Two", duration: "4:00", writer: "A Person", credit: "Person" },
      ],
      personnel: { musicians: [{ name: "A Person", roles: "Vocals" }], production: [] },
    },
    errors: [],
    warnings: [],
  };
}

test("genres come from js/config.js", () => {
  assert.ok(catalog.genres.has("R&B/Soul"));
  assert.ok(catalog.genres.has("Hip-Hop"));
  assert.equal(catalog.genres.size, 12);
});

test("a valid plan passes", () => {
  const plan = makePlan();
  assert.ok(validatePlan(plan, catalog), plan.errors.join("; "));
});

test("rejections", () => {
  const cases = {
    "existing slug": makePlan("abbey-road-the-beatles"),
    "bad slug": makePlan("Bad Slug!"),
    "unknown genre": makePlan(undefined, { genre: "Polka" }),
    "missing label": makePlan(undefined, { label: "" }),
    "missing note": makePlan(undefined, { note: " " }),
    "bad year": makePlan(undefined, { year: 1066 }),
    "title + artist clash": makePlan(undefined, { title: "Abbey Road", artist: "The Beatles" }),
  };
  cases["no cover"] = { ...makePlan("no-cover"), cover: null };
  const tiny = makePlan("tiny-cover");
  tiny.cover = { ...tiny.cover, width: 120, height: 120 };
  cases["tiny cover"] = tiny;
  const noTracks = makePlan("no-tracks");
  noTracks.tracks.tracks = [];
  cases["no tracks"] = noTracks;
  const markup = makePlan("markup");
  markup.tracks.tracks[0].title = "[[One]]";
  cases["wiki markup"] = markup;
  for (const [name, plan] of Object.entries(cases)) {
    assert.equal(validatePlan(plan, catalog), false, `${name} should be rejected`);
    assert.ok(plan.errors.length, name);
  }
  assert.match(cases["bad slug"].errors[0], /^invalid slug 'Bad Slug!'$/);
  assert.match(cases["unknown genre"].errors.join(), /genre 'Polka' is not one of \['Alternative'/);
});

test("a repeated track title is a warning", () => {
  const plan = makePlan("dupe-tracks");
  plan.tracks.tracks[1].title = "One";
  assert.ok(validatePlan(plan, catalog), plan.errors.join("; "));
  assert.ok(plan.warnings.some((x) => x.includes("repeated track titles")));
});

test("warnings do not block", () => {
  const plan = makePlan();
  plan.tracks.tracks[0].writer = "";
  plan.tracks.personnel = { musicians: [], production: [] };
  assert.ok(validatePlan(plan, catalog));
  assert.ok(plan.warnings.some((x) => x === "missing writers on tracks [1]"));
  assert.ok(plan.warnings.some((x) => x.includes("personnel")));
});

test("cover titles: live and edition suffixes match the original title", () => {
  assert.ok(titleOk("At San Quentin (Live)", "At San Quentin"));
  assert.ok(titleOk("Abbey Road (Remastered)", "Abbey Road"));
  assert.equal(titleOk("At San Quentin (Legacy Edition) [Live]", "At San Quentin"), false);
  assert.equal(titleOk("At Folsom Prison (Live)", "At San Quentin"), false);
});

test("image info: PNG dimensions, a real JPEG cover, and non-images", () => {
  assert.deepEqual(imageInfo(png(321, 123, 0)), { ext: ".png", width: 321, height: 123 });
  const jpeg = imageInfo(new Uint8Array(fs.readFileSync(path.join(root, "assets/covers/abbey-road-the-beatles.jpg"))));
  assert.equal(jpeg.ext, ".jpg");
  assert.ok(jpeg.width > 0 && jpeg.height > 0);
  assert.deepEqual(imageInfo(new TextEncoder().encode("<html>nope</html>")), { ext: null, width: 0, height: 0 });
});

test("thumbUrl: iTunes artwork size, Wikimedia thumbnails, nothing for other hosts", () => {
  assert.equal(thumbUrl("https://is1.mzstatic.com/image/thumb/x/1000x1000bb.jpg"), "https://is1.mzstatic.com/image/thumb/x/250x250bb.jpg");
  assert.equal(
    thumbUrl("https://upload.wikimedia.org/wikipedia/en/4/42/Beatles_-_Abbey_Road.jpg"),
    "https://upload.wikimedia.org/wikipedia/en/thumb/4/42/Beatles_-_Abbey_Road.jpg/250px-Beatles_-_Abbey_Road.jpg"
  );
  assert.equal(
    thumbUrl("https://upload.wikimedia.org/wikipedia/commons/a/a4/Cover.jpg?utm_source=en.wikipedia.org&utm_content=original"),
    "https://upload.wikimedia.org/wikipedia/commons/thumb/a/a4/Cover.jpg/250px-Cover.jpg"
  );
  assert.equal(thumbUrl("https://upload.wikimedia.org/wikipedia/en/thumb/4/42/A.jpg/300px-A.jpg"), null);
  assert.equal(thumbUrl("https://example.com/cover.jpg"), null);
});
