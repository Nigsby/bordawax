import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { GENRE_STYLES, normKey } from "../js/config.js";
import { artistOk, itunesCover, thumbUrl, titleOk } from "../src/importer/covers.js";
import { imageInfo } from "../src/importer/image.js";
import { fieldDefects, validatePlan } from "../src/importer/validate.js";
import * as w from "../src/importer/wikipedia.js";
import { png } from "./helpers/d1.mjs";

// Importer tests (first ported from the retired Python importer's tests), plus real
// Wikipedia pages (tests/fixtures/wikipedia)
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

// --- pages the importer once got wrong (tests/fixtures/wikipedia-excerpts) ---

const excerpt = (slug) => w.parsePage(fs.readFileSync(path.join(root, "tests/fixtures/wikipedia-excerpts", `${slug}.wikitext`), "utf8"));
const track = (slug, n) => excerpt(slug).tracks[n - 1];
const pick = (t) => ({ title: t.title, duration: t.duration, writer: t.writer, credit: t.credit });

test('"Band (A, B, and C)" credits the members, without stray brackets or full stops', () => {
  assert.deepEqual(pick(track("fun-house-the-stooges", 1)), {
    title: "Down on the Street",
    duration: "3:42",
    writer: "The Stooges (Dave Alexander, Ron Asheton, Scott Asheton, and Iggy Pop)",
    credit: "Alexander, Asheton, Asheton, Pop",
  });
  assert.equal(track("daydream-nation-sonic-youth", 1).credit, "Moore, Gordon, Ranaldo, Shelley");
  assert.equal(w.surnameCredit("Can (Holger Czukay, Michael Karoli, Jaki Liebezeit, Irmin Schmidt, Damo Suzuki)."), "Czukay, Karoli, Liebezeit, Schmidt, Suzuki");
});

test("per-part credits name the people, not the parts", () => {
  assert.deepEqual(pick(track("horses-patti-smith", 1)), {
    title: "Gloria",
    duration: "5:54",
    writer: "Patti Smith (part one), Van Morrison (part two)",
    credit: "Smith, Morrison",
  });
  const land = track("horses-patti-smith", 7);
  assert.equal(land.writer, "Patti Smith (parts one and three), Chris Kenner (part two), Antoine Domino (part two)");
  assert.equal(land.credit, "Smith, Kenner, Domino");
});

test("credit qualifiers are dropped; a Lyrics column is a writing credit", () => {
  assert.deepEqual(pick(track("the-holy-bible-manic-street-preachers", 1)), {
    title: "Yes",
    duration: "4:59",
    writer: "Richey Edwards (credited as Richey James)",
    credit: "Edwards",
  });
  // Expanded from the personnel.
  assert.equal(track("the-holy-bible-manic-street-preachers", 2).writer, "Nicky Wire");
});

test("production notes never become writers", () => {
  assert.equal(track("homogenic-bjork", 1).writer, "Björk");
  assert.equal(track("homogenic-bjork", 2).writer, "Björk, Sjón");
  assert.equal(track("pure-heroine-lorde", 1).writer, "Ella Yelich-O'Connor, Joel Little");
  assert.equal(track("3-feet-high-and-rising-de-la-soul", 4).writer, "Kelvin Mercer, David Jolicoeur, Vincent Mason, Paul Huston");
  assert.equal(track("highway-61-revisited-bob-dylan", 1).writer, "Bob Dylan");
  assert.equal(w.writerText("Angus Young, Malcolm Young, and Brian Johnson."), "Angus Young, Malcolm Young, and Brian Johnson");
  assert.equal(w.writerText("Kendrick Duckworth, Ro. Isley, Ronald Bruner Jr."), "Kendrick Duckworth, Ro. Isley, Ronald Bruner Jr.");
  assert.equal(w.writerText("Hidden track"), "");
  assert.equal(w.writerText("and produced by Madonna and Patrick Leonard"), "Madonna and Patrick Leonard");
  for (const slug of ["homogenic-bjork", "pure-heroine-lorde", "3-feet-high-and-rising-de-la-soul", "enter-the-wu-tang-36-chambers-wu-tang-clan"]) {
    assert.deepEqual(fieldDefects(excerpt(slug).tracks, null), [], slug);
  }
});

test("a group writer is credited whole; a solo artist by surname", () => {
  assert.deepEqual(pick(track("enter-the-wu-tang-36-chambers-wu-tang-clan", 1)), {
    title: "Bring da Ruckus",
    duration: "4:11",
    writer: "Wu-Tang Clan",
    credit: "Wu-Tang Clan",
  });
  assert.equal(w.surnameCredit("Wu-Tang Clan"), "Clan");
  assert.equal(w.surnameCredit("Michael Jackson", ["Wu-Tang Clan"]), "Jackson");
});

test("hlist titles, apostrophe templates and nested lists", () => {
  assert.equal(track("enter-the-wu-tang-36-chambers-wu-tang-clan", 5).title, "Can It Be All So Simple / Intermission");
  assert.equal(track("enter-the-wu-tang-36-chambers-wu-tang-clan", 6).title, "Da Mystery of Chessboxin'");
  assert.equal(track("enter-the-wu-tang-36-chambers-wu-tang-clan", 12).title, "Wu-Tang: 7th Chamber – Part II / Conclusion");
  assert.equal(w.clean("Chessboxin{{' \"}} and {{\"'}}x{{'}}s"), "Chessboxin'\" and \"'x's");
  const roles = excerpt("enter-the-wu-tang-36-chambers-wu-tang-clan").personnel.production.find((p) => p.name === "Ol' Dirty Bastard");
  assert.equal(roles.roles, 'Co-production ("Da Mystery of Chessboxin\'")');
  assert.equal(w.titleText('Trilogy"\n* a) "The Wonder" – 4:16\n* b) "Hyperstation"'), "Trilogy");
  assert.equal(w.durationText("* 4:16\n* 7:00"), "4:16");
  assert.equal(track("american-idiot-green-day", 2).title, "Jesus of Suburbia");
  assert.equal(track("talking-book-stevie-wonder", 5).writer, "Stevie Wonder, Yvonne Wright");
});

test("only the original edition's track listing is kept", () => {
  const tracks = excerpt("pure-heroine-lorde").tracks;
  assert.equal(tracks.length, 10);
  assert.equal(tracks[9].title, "A World Alone");
});

test("notes and hidden tracks stay out of titles and writers", () => {
  assert.equal(track("ready-to-die-the-notorious-b-i-g", 8).title, "Fuck Me (Interlude)");
  assert.equal(track("ready-to-die-the-notorious-b-i-g", 14).duration, "5:21");
  assert.deepEqual(pick(track("the-libertines-the-libertines", 14)), {
    title: "What Became of the Likely Lads / France",
    duration: "5:54",
    writer: "Peter Doherty, Carl Barât",
    credit: "Doherty–Barât",
  });
  assert.equal(track("jagged-little-pill-alanis-morissette", 13).title, "You Oughta Know (Jimmy the Saint Blend) / Your House (a cappella)");
});

test("personnel: dashes, entities, typos and role lists", () => {
  const find = (slug, name) => {
    const p = excerpt(slug).personnel;
    return [...p.musicians, ...p.production].find((x) => x.name === name);
  };
  assert.equal(find("the-fame-monster-lady-gaga", "Jack Joseph Puig").roles, "Mixing (track 4)");
  assert.equal(find("graceland-paul-simon", "Rob Mounsey").roles, "Synthesizers (1, 6), horn arrangements (6) (uncredited)");
  assert.match(find("a-seat-at-the-table-solange", "Adam Bainbridge").roles, /^Production \(tracks 7, 10, 18\), guitar/);
  assert.match(find("sos-sza", "Travis Scott").roles, /^Additional vocals \(4\); lead vocals \(20\)$/);
  assert.equal(find("baduizm-erykah-badu", "Sharon Kearney").roles, "Assistant engineer (11)");
  for (const slug of ["a-seat-at-the-table-solange", "sos-sza", "baduizm-erykah-badu", "enter-the-wu-tang-36-chambers-wu-tang-clan"]) {
    assert.deepEqual(fieldDefects([], excerpt(slug).personnel), [], slug);
  }
});

test("field defects: what the live scan found is flagged", () => {
  const paths = (tracks, personnel = null) => fieldDefects(tracks, personnel).filter((d) => d.level === "error").map((d) => d.path);
  const t = (o) => ({ number: 1, title: "Song", duration: "3:00", writer: "A Person", credit: "Person", ...o });
  assert.deepEqual(paths([t({ credit: "Moore, Gordon, Ranaldo, Shelley)" })]), ["tracks.1.credit"]);
  assert.deepEqual(paths([t({ credit: "one)–two)" })]), ["tracks.1.credit"]);
  assert.deepEqual(paths([t({ writer: "produced by Björk, Mark Bell" })]), ["tracks.1.writer"]);
  assert.deepEqual(paths([t({ writer: "Bob Dylan." })]), ["tracks.1.writer"]);
  assert.deepEqual(paths([t({ writer: "*Wonder *Yvonne Wright" })]), ["tracks.1.writer"]);
  assert.deepEqual(paths([t({ writer: "Hidden track", credit: "track" })]), ["tracks.1.writer", "tracks.1.credit"]);
  assert.deepEqual(paths([t({ title: 'Can It Be All So Simple", "Intermission' })]), ["tracks.1.title"]);
  assert.deepEqual(paths([t({ title: "Trilogy\" * a) x" })]), ["tracks.1.title"]);
  assert.deepEqual(paths([t({ duration: "5:21 (4:33 censored)" })]), ["tracks.1.duration"]);
  assert.deepEqual(paths([t({ writer: "Martin L. Gore. All lead vocals by Dave Gahan" })]), ["tracks.1.writer"]);
  assert.deepEqual(paths([t({ credit: "(Lyrics), (Lyrics), (Music)" })]), ["tracks.1.credit"]);
  assert.deepEqual(paths([], { musicians: [], production: [{ name: "X", roles: "Co-production {{' \"}}" }] }), ["personnel.production.1.roles"]);
  assert.deepEqual(paths([], { musicians: [], production: [{ name: "X", roles: "Mixing {track 4)" }] }), ["personnel.production.1.roles"]);
  // Real data that looks odd but is right.
  assert.deepEqual(fieldDefects([t({ title: "[untitled]" }), t({ writer: "Calvin Broadus Jr.", credit: "Broadus" })], { musicians: [{ name: "P*Nut", roles: "Bass" }], production: [] }), []);
  const long = fieldDefects([t({ title: "x".repeat(121) })], null);
  assert.deepEqual(long.map((d) => d.level), ["warning"]);
});

test("validatePlan blocks the new defects", () => {
  const plan = makePlan("bad-credits");
  plan.tracks.tracks[0].credit = "Moore, Gordon)";
  plan.tracks.tracks[1].writer = "produced by Someone";
  assert.equal(validatePlan(plan, catalog), false);
  assert.ok(plan.errors.some((e) => e.includes("unbalanced brackets or quotes in track 1 credit")));
  assert.ok(plan.errors.some((e) => e.includes("track 2 writer has production notes")));
});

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
  assert.ok(titleOk("The Idler Wheel Is Wiser than the Driver of the Screw and Whipping Cords", "The Idler Wheel..."));
  assert.ok(!titleOk("Abbey Road", "Abbey..."), "too short a prefix to trust");
  assert.ok(!titleOk("Abbey Road", "Abbey"));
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

// --- BBC Radio 2 list imports ---

test("a page whose only listings are named editions or formats still yields the album's listing", () => {
  assert.equal(excerpt("brothers-in-arms-dire-straits").tracks.length, 9);
  assert.equal(track("falling-into-you-celine-dion", 1).title, "It's All Coming Back to Me Now");
  assert.equal(excerpt("come-on-over-shania-twain").tracks.length, 16);
  assert.equal(track("come-on-over-shania-twain", 1).credit, "Twain–Lange");
});

test('a prose exception ("except \\"Money for Nothing\\", written by Knopfler and Sting") credits that track', () => {
  assert.equal(track("brothers-in-arms-dire-straits", 1).writer, "Mark Knopfler");
  assert.equal(track("brothers-in-arms-dire-straits", 2).writer, "Mark Knopfler, Sting");
});

test('empty "titleN =" placeholders are skipped and "All songs by X" is a writing credit', () => {
  const { tracks } = excerpt("an-innocent-man-billy-joel");
  assert.equal(tracks.length, 10);
  assert.ok(tracks.every((t) => t.title && t.writer === "Billy Joel"));
});

test('"(instrumental)" lyrics are not a writer, and the all-music line credits the composers', () => {
  assert.equal(track("invisible-touch-genesis", 8).writer, "Tony Banks, Phil Collins, Mike Rutherford");
  assert.equal(track("invisible-touch-genesis", 1).writer, "Phil Collins, Tony Banks, Mike Rutherford");
});

test("footnote <sup> markers are dropped from titles", () => {
  assert.equal(track("double-fantasy-john-lennon-and-yoko-ono", 9).title, "Yes, I'm Your Angel");
});

test("a roles parenthesis the page never closes is closed at the end of the line", () => {
  const { musicians } = excerpt("the-chirping-crickets-the-crickets").personnel;
  const niki = musicians.find((m) => m.name === "Niki Sullivan");
  assert.match(niki.roles, /^Rhythm guitar \(except on .*Love”\)$/u);
});

test("an untitled track with a length is kept as Untitled; only empty placeholders are dropped", () => {
  const page = "==Track listing==\n{{Track listing\n| all_writing = Noel Gallagher\n| title1 = Hello\n| length1 = 3:21\n| title2 = \n| length2 = 0:44\n| title3 = \n| length3 = \n}}\n";
  assert.deepEqual(w.parsePage(page).tracks.map((t) => [t.title, t.duration]), [["Hello", "3:21"], ["Untitled", "0:44"]]);
});

test('a second edition subheading ("===Très Chic===") or a "re-issue" ends the listing', () => {
  assert.equal(excerpt("cest-chic-chic").tracks.length, 8);
  assert.equal(excerpt("moody-blue-elvis-presley").tracks.length, 10);
});

test('"written and arranged by", spaced "flat list" writers and role notes', () => {
  assert.equal(track("rio-duran-duran", 1).writer, "Simon Le Bon, Andy Taylor, John Taylor, Roger Taylor, Nick Rhodes");
  assert.equal(track("rio-duran-duran", 1).credit, "Le Bon, Taylor, Taylor, Taylor, Rhodes");
  assert.equal(track("guilty-barbra-streisand", 1).writer, "Barry Gibb, Maurice Gibb, Robin Gibb");
  assert.equal(track("true-blue-madonna", 1).writer, "Brian Elliot, Madonna");
});

test("surname keeps a capitalised particle", () => {
  assert.equal(w.surname("Simon Le Bon"), "Le Bon");
  assert.equal(w.surname("Lana Del Rey"), "Del Rey");
  assert.equal(w.surname("Ludwig van Beethoven"), "Beethoven");
});

test("iTunes matching ignores accents and reads + as and", () => {
  assert.ok(titleOk("Flesh + Blood", "Flesh and Blood"));
  assert.ok(artistOk("Céline Dion", "Celine Dion"));
  assert.ok(!titleOk("Flesh", "Flesh and Blood"));
});

test("resolve uses the submitted year to pick between same-named albums", async () => {
  // Peter Gabriel's first four albums are all called "Peter Gabriel".
  const pages = {
    "Peter Gabriel (1977 album)": "{{Infobox album\n| name = Peter Gabriel\n| artist = [[Peter Gabriel]]\n| released = 25 February 1977\n}}",
    "Peter Gabriel (Peter Gabriel album)": "{{Infobox album\n| name = Peter Gabriel\n| artist = [[Peter Gabriel]]\n| released = 30 May 1980\n}}",
  };
  const realFetch = w.io.fetch;
  const realSleep = w.io.sleep;
  const asked = [];
  w.io.sleep = async () => {};
  w.io.fetch = async (url) => {
    const p = new URL(String(url)).searchParams;
    if (p.get("action") === "parse") {
      asked.push(p.get("page"));
      const text = pages[p.get("page")];
      return new Response(JSON.stringify(text ? { parse: { title: p.get("page"), wikitext: { "*": text } } } : { error: { code: "missingtitle" } }));
    }
    return new Response(JSON.stringify({ query: { search: [] } }));
  };
  try {
    const [title1977] = await w.resolve({ title: "Peter Gabriel", artist: "Peter Gabriel", year: 1977 });
    assert.equal(title1977, "Peter Gabriel (1977 album)");
    assert.equal(asked[0], "Peter Gabriel (1977 album)");
    // With 1977 asked for, the 1980 page is never accepted even when it's the only one found.
    delete pages["Peter Gabriel (1977 album)"];
    assert.deepEqual(await w.resolve({ title: "Peter Gabriel", artist: "Peter Gabriel", year: 1977 }), [null, null]);
    // Without a year the old order still applies.
    const [any] = await w.resolve({ title: "Peter Gabriel", artist: "Peter Gabriel" });
    assert.equal(any, "Peter Gabriel (Peter Gabriel album)");
  } finally {
    w.io.fetch = realFetch;
    w.io.sleep = realSleep;
  }
});

test("a submitted year far from Wikipedia's fails validation", () => {
  const plan = {
    slug: "x-y",
    entry: { title: "X", artist: "Y", year: 1977, genre: Object.keys(GENRE_STYLES)[0], label: "", note: "" },
    page: "X (1980 album)",
    wikipedia_year: 1980,
    cover: { data: png(640, 640), ext: ".png", width: 640, height: 640, source: "test" },
    tracks: { slug: "x-y", source: "wikipedia", tracks: [{ number: 1, title: "Song", duration: "3:00", writer: "A B", credit: "B" }], personnel: { musicians: [{ name: "A B", roles: "Vocals" }], production: [] } },
    errors: [],
    warnings: [],
  };
  validatePlan(plan, { slugs: new Set(), titleKeys: new Set(), genres: new Set(Object.keys(GENRE_STYLES)) });
  assert.ok(plan.errors.some((e) => e.includes("differs from Wikipedia's 1980")), plan.errors.join("; "));
});

test("'with additional writers noted' adds a track's own writers to the main ones", () => {
  const text = `==Track listing==
{{track listing
| headline = Side one
| all_writing = [[Peter Gabriel]], with additional writers noted.
| title1 = Solsbury Hill
| length1 = 4:21
| title2 = Excuse Me
| length2 = 3:20
| writer2 = Martin Hall
}}`;
  const tracks = w.parseTracklists(text, "");
  assert.deepEqual(tracks.map((t) => [t.writer, t.credit]), [
    ["Peter Gabriel", "Gabriel"],
    ["Peter Gabriel, Martin Hall", "Gabriel–Hall"],
  ]);
});

test("planAlbum capitalises a leading 'the' that Wikipedia writes in lower case", async () => {
  const realFetch = w.io.fetch;
  const realSleep = w.io.sleep;
  w.io.sleep = async () => {};
  w.io.fetch = async (url) => {
    const u = new URL(String(url));
    const p = u.searchParams;
    if (u.host.endsWith("wikipedia.org") && p.get("action") === "parse") {
      const text = "{{Infobox album\n| name = Synchronicity\n| artist = [[the Police]]\n| released = 1983\n}}";
      return new Response(JSON.stringify({ parse: { title: "Synchronicity (album)", wikitext: { "*": text } } }));
    }
    return new Response(JSON.stringify({ results: [], query: { search: [], pages: {} } }));
  };
  try {
    const { planAlbum } = await import("../src/importer/index.js");
    const plan = await planAlbum({ id: "s", title: "Synchronicity", artist: "The Police", album_slug: "synchronicity-the-police", genre: "Rock", label: "A&M", note: "n" });
    assert.equal(plan.entry.artist, "The Police");
  } finally {
    w.io.fetch = realFetch;
    w.io.sleep = realSleep;
  }
});

test("itunesCover also returns the matched album's collectionId", async () => {
  const realFetch = w.io.fetch;
  const realSleep = w.io.sleep;
  w.io.sleep = async () => {};
  w.io.fetch = async () =>
    new Response(
      JSON.stringify({
        results: [
          { wrapperType: "collection", collectionId: 1, collectionName: "A Rush of Blood to the Head (Live)", artistName: "Coldplay", artworkUrl100: "x/100x100bb.jpg" },
          { wrapperType: "collection", collectionId: 1122775993, collectionName: "A Rush of Blood to the Head", artistName: "Coldplay", artworkUrl100: "https://a/100x100bb.jpg", releaseDate: "2002-08-26" },
        ],
      })
    );
  try {
    const [url, desc, id] = await itunesCover("A Rush of Blood to the Head", "Coldplay", 2002);
    assert.equal(url, "https://a/1000x1000bb.jpg");
    assert.match(desc, /^iTunes: Coldplay/);
    assert.equal(id, "1122775993");
    w.io.fetch = async () => new Response(JSON.stringify({ results: [] }));
    assert.deepEqual(await itunesCover("Nothing", "Nobody"), [null, null, null]);
  } finally {
    w.io.fetch = realFetch;
    w.io.sleep = realSleep;
  }
});

test("infobox: an HTML comment after the template name is allowed", () => {
  const text = "{{Infobox album<!-- See Wikipedia:WikiProject_Albums -->\n| released = {{start date|2011|1|25}}\n| label = [[Merge Records|Merge]]\n}}";
  const ib = w.infobox(text);
  assert.equal(ib.label, "[[Merge Records|Merge]]");
  assert.match(ib.released, /2011/);
});

test("personnel: names with only track numbers, and a minus sign used as the dash", () => {
  const page =
    "==Personnel==\n'''Musicians'''\n* Richard Dodd (1–4, 6–10)\n* Kenny Gilmore (4, and 8)\n* Andrew Whiteman − performer, guitar\n";
  assert.deepEqual(w.parsePersonnel(page).musicians, [
    { name: "Richard Dodd", roles: "Musician (tracks 1–4, 6–10)" },
    { name: "Kenny Gilmore", roles: "Musician (tracks 4 and 8)" },
    { name: "Andrew Whiteman", roles: "Performer, guitar" },
  ]);
});

test("writers: closing a bracket left open by an except-where-noted cut", () => {
  const page =
    "==Track listing==\n{{Track listing\n| all_writing = [[Modest Mouse]] (Isaac Brock, Eric Judy and Jeremiah Green, except where noted.\n| title1 = Heart Cooks Brain\n| length1 = 4:03\n}}\n";
  assert.equal(w.parsePage(page).tracks[0].writer, "Modest Mouse (Isaac Brock, Eric Judy and Jeremiah Green)");
});

test("matching folds accents and straightens curly quotes typed in a suggestion", () => {
  assert.equal(w.norm("Sinéad O'Connor"), w.norm("Sinead O'Connor"));
  assert.equal(w.norm("Björk"), "bjork");
  assert.equal(w.straightQuotes("I Do Not Want What I Haven’t Got"), "I Do Not Want What I Haven't Got");
  assert.equal(w.straightQuotes("“Heroes”"), '"Heroes"');
});

test("fetchCover uses the Apple match found in the browser, without searching iTunes", async () => {
  // Apple answers 403 to Cloudflare's servers, so the admin's browser does the iTunes search.
  const { fetchCover } = await import("../src/importer/covers.js");
  const { png } = await import("./helpers/d1.mjs");
  const realFetch = w.io.fetch;
  const realSleep = w.io.sleep;
  w.io.sleep = async () => {};
  const asked = [];
  w.io.fetch = async (url) => {
    asked.push(String(url));
    if (String(url).includes("itunes.apple.com")) return new Response("forbidden", { status: 403 });
    return new Response(String(url).includes("mzstatic") ? png(1000, 1000) : png(293, 300));
  };
  try {
    const apple = { appleId: "1586832328", artworkUrl: "https://is1-ssl.mzstatic.com/a/1000x1000bb.jpg", source: "iTunes: Cat Stevens - Teaser And The Firecat (2021 Remaster)" };
    const cover = await fetchCover("Teaser and the Firecat", "Cat Stevens", 1971, "https://upload.wikimedia.org/x.jpg", apple);
    assert.equal(cover.width, 1000);
    assert.equal(cover.appleId, "1586832328");
    assert.match(cover.source, /^iTunes: Cat Stevens/);
    assert.equal(cover.itunesNote, null);
    assert.ok(!asked.some((u) => u.includes("itunes.apple.com")), "no iTunes search from the server");

    // Only Apple's image servers are trusted for an "Apple" cover; anything else falls back.
    asked.length = 0;
    const bad = await fetchCover("Teaser and the Firecat", "Cat Stevens", 1971, "https://upload.wikimedia.org/x.jpg", { ...apple, artworkUrl: "https://evil.example/x.jpg" });
    assert.equal(bad.width, 293);
    assert.equal(bad.appleId, null);
    assert.equal(bad.itunesNote, "no matching iTunes album");
    assert.ok(!asked.some((u) => u.includes("evil.example")));

    // A failed browser lookup is reported, and the server doesn't try iTunes itself.
    asked.length = 0;
    const failed = await fetchCover("Teaser and the Firecat", "Cat Stevens", 1971, "https://upload.wikimedia.org/x.jpg", { error: "HTTP 503" });
    assert.match(failed.itunesNote, /failed in the browser: HTTP 503/);
    assert.ok(!asked.some((u) => u.includes("itunes.apple.com")));
  } finally {
    w.io.fetch = realFetch;
    w.io.sleep = realSleep;
  }
});

test("cleanApple keeps only a well-formed Apple match from the browser", async () => {
  const { cleanApple } = await import("../src/imports.js");
  assert.equal(cleanApple(undefined), undefined, "no match sent: the importer searches itself");
  assert.equal(cleanApple(null), null);
  assert.equal(cleanApple("x"), null);
  assert.equal(cleanApple({ appleId: "abc", artworkUrl: "https://is1-ssl.mzstatic.com/a.jpg" }), null);
  assert.deepEqual(cleanApple({ appleId: 1586832328, artworkUrl: "https://is1-ssl.mzstatic.com/a.jpg", extra: 1 }), {
    appleId: "1586832328",
    artworkUrl: "https://is1-ssl.mzstatic.com/a.jpg",
    source: "iTunes",
  });
  assert.deepEqual(cleanApple({ error: "HTTP 503" }), { error: "HTTP 503" });
});

test("isAppleArtwork accepts only https mzstatic.com addresses", async () => {
  const { isAppleArtwork } = await import("../js/apple-match.js");
  assert.ok(isAppleArtwork("https://is1-ssl.mzstatic.com/image/thumb/a/1000x1000bb.jpg"));
  assert.ok(!isAppleArtwork("http://is1-ssl.mzstatic.com/a.jpg"));
  assert.ok(!isAppleArtwork("https://mzstatic.com.evil.example/a.jpg"));
  assert.ok(!isAppleArtwork("https://evilmzstatic.com/a.jpg"));
  assert.ok(!isAppleArtwork("not a url"));
});

test("genreList turns the infobox genre field into display names", () => {
  assert.deepEqual(w.genreList("{{hlist|[[Grunge]]|[[alternative rock]]}}<!--DO NOT CHANGE-->"), ["Grunge", "Alternative rock"]);
  assert.deepEqual(w.genreList("{{hlist|[[Soft rock]]<ref>{{cite book|title=X}}</ref>|[[Pop music|pop]]<ref name=a/>}}"), ["Soft rock", "Pop"]);
  assert.deepEqual(w.genreList("{{flatlist|\n* [[R&B]]\n* [[Soul music|soul]]\n}}"), ["R&B", "Soul"]);
  assert.deepEqual(w.genreList("Rock, pop"), ["Rock", "Pop"]);
  // Duplicates spelled differently are dropped, and the list is capped.
  assert.deepEqual(w.genreList("[[Hip hop music|Hip-hop]], [[hip hop]], [[a]], [[b]], [[c]], [[d]], [[e]]"), ["Hip-hop", "A", "B", "C", "D"]);
  assert.deepEqual(w.genreList(""), []);
});
