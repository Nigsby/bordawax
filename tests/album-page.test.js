import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Server-rendered album pages and the generated sitemap, run against the real data files.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const baseline = JSON.parse(fs.readFileSync(path.join(root, "tests/fixtures/consensus-baseline.json"), "utf8"));
const albums = JSON.parse(fs.readFileSync(path.join(root, "data/albums.json"), "utf8")).albums;

/** Minimal Worker env: ASSETS reads repo files; D1 returns no Community ranking and the given comments. */
function fakeEnv({ comments = [] } = {}) {
  return {
    ASSETS: {
      async fetch(url) {
        const file = path.join(root, decodeURIComponent(new URL(url).pathname));
        if (!file.startsWith(root) || !fs.existsSync(file)) return new Response("Not found", { status: 404 });
        return new Response(fs.readFileSync(file));
      },
    },
    DB: {
      prepare(sql) {
        return {
          bind() {
            return this;
          },
          async first() {
            return null;
          },
          async all() {
            return { results: /FROM comments/.test(sql) ? comments : [] };
          },
        };
      },
    },
  };
}

const { handleAlbumPage, albumTitle, albumDescription } = await import("../src/pages/album.js");
const { getAlbumView, sitemapEntries } = await import("../src/pages/catalog.js");
const { escapeHtml, isoDuration, truncate } = await import("../src/pages/html.js");
const { sitemapXml, handleSitemap } = await import("../src/pages/sitemap.js");

const get = (slug, env = fakeEnv()) => handleAlbumPage(new Request(`https://bordawax.com/album/${slug}`), env);
const ldBlocks = (html) =>
  [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));

test("album page ranks match the archive's equal-weight consensus exactly", async () => {
  const env = fakeEnv();
  for (const [i, slug] of baseline.equal.top.entries()) {
    const view = await getAlbumView(env, slug);
    assert.equal(view.rank, i + 1, slug);
    assert.equal(view.score, baseline.equal.scores[slug][0], slug);
  }
});

test("album page is plain HTML with title, artist, tracks, canonical and valid structured data", async () => {
  const res = await get("abbey-road-the-beatles");
  assert.equal(res.status, 200);
  assert.match(res.headers.get("Content-Type"), /text\/html/);
  const html = await res.text();
  assert.match(html, /<h1[^>]*>Abbey Road<\/h1>/);
  assert.match(html, /The Beatles/);
  assert.match(html, /Come Together/);
  assert.match(html, /<link rel="canonical" href="https:\/\/bordawax\.com\/album\/abbey-road-the-beatles" \/>/);
  assert.match(html, /<meta property="og:image" content="https:\/\/bordawax\.com\/assets\/covers\/abbey-road-the-beatles\.jpg" \/>/);
  const [album, crumbs] = ldBlocks(html);
  assert.equal(album["@type"], "MusicAlbum");
  assert.equal(album.name, "Abbey Road");
  assert.equal(album.byArtist.name, "The Beatles");
  assert.equal(album.track.itemListElement[0].item.name, "Come Together");
  assert.equal(album.track.itemListElement[0].item.duration, "PT4M20S");
  assert.equal(crumbs["@type"], "BreadcrumbList");
});

test("every catalogue album renders, with its own title and a parseable JSON-LD block", async () => {
  const env = fakeEnv();
  for (const [slug, meta] of Object.entries(albums)) {
    const res = await get(slug, env);
    assert.equal(res.status, 200, slug);
    const html = await res.text();
    assert.ok(html.includes(escapeHtml(meta.title)), `${slug}: title missing`);
    assert.equal(ldBlocks(html)[0].name, meta.title, slug);
  }
});

test("unknown albums are a noindex 404; a trailing slash redirects to the canonical URL", async () => {
  const missing = await get("not-a-real-album");
  assert.equal(missing.status, 404);
  assert.match(await missing.text(), /<meta name="robots" content="noindex" \/>/);
  assert.equal((await get("../data/albums.json")).status, 404);
  const slash = await handleAlbumPage(new Request("https://bordawax.com/album/abbey-road-the-beatles/"), fakeEnv());
  assert.equal(slash.status, 301);
  assert.equal(slash.headers.get("Location"), "https://bordawax.com/album/abbey-road-the-beatles");
});

test("comments are escaped, and a hostile one can't break out of the page", async () => {
  const env = fakeEnv({ comments: [{ body: '<script>alert(1)</script> "quoted" & more', created_at: Date.now(), name: "<b>Mallory</b>" }] });
  const html = await (await get("abbey-road-the-beatles", env)).text();
  assert.ok(!html.includes("<script>alert(1)</script>"));
  assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.ok(html.includes("&lt;b&gt;Mallory&lt;/b&gt;"));
});

test("titles and descriptions stay within search-result limits", async () => {
  const env = fakeEnv();
  for (const slug of Object.keys(albums)) {
    const view = await getAlbumView(env, slug);
    assert.ok(albumTitle(view.album).length <= 66, `${slug}: title too long`);
    assert.ok(albumDescription(view).length <= 160, `${slug}: description too long`);
  }
});

test("html helpers: escaping, ISO durations and truncation", () => {
  assert.equal(escapeHtml(`<a href="x">'&'</a>`), "&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;");
  assert.equal(isoDuration("4:20"), "PT4M20S");
  assert.equal(isoDuration("3:00"), "PT3M");
  assert.equal(isoDuration("0:45"), "PT45S");
  assert.equal(isoDuration("1:02:03"), "PT1H2M3S");
  assert.equal(isoDuration(""), null);
  assert.equal(isoDuration("abc"), null);
  assert.equal(truncate("short", 10), "short");
  assert.ok(truncate("a sentence that is definitely longer than twenty", 20).length <= 20);
});

test("sitemap lists the homepage, privacy and every album page", async () => {
  const res = await handleSitemap(fakeEnv());
  assert.match(res.headers.get("Content-Type"), /application\/xml/);
  const xml = await res.text();
  const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  // Homepage, privacy, 7 list pages (consensus + six sources; Community is left out until
  // published), the browse pages (/best and each decade, year, genre and artist page), the
  // blog, the daily quiz and every album.
  const { browse, blog } = await sitemapEntries(fakeEnv());
  assert.ok(browse.includes("/best") && browse.includes("/best/1970s"));
  assert.ok(blog.includes("/blog"));
  assert.equal(locs.length, Object.keys(albums).length + 2 + 7 + browse.length + blog.length + 1);
  assert.ok(locs.includes("https://bordawax.com/quiz"));
  assert.ok(locs.includes("https://bordawax.com/best/1970s"));
  assert.ok(locs.includes("https://bordawax.com/list/rolling-stone"));
  assert.ok(locs.includes("https://bordawax.com/list/bbc-radio-2"));
  assert.ok(locs.includes("https://bordawax.com/list/pitchfork-readers"));
  assert.ok(!locs.includes("https://bordawax.com/list/community"));
  assert.ok(locs.every((l) => l.startsWith("https://bordawax.com/")));
  assert.ok(locs.includes("https://bordawax.com/album/abbey-road-the-beatles"));
  assert.equal(new Set(locs).size, locs.length);
  assert.match(sitemapXml(["x"], "2026-12-24"), /<lastmod>2026-12-24<\/lastmod>/);
  assert.doesNotMatch(sitemapXml(["x"], "not a date"), /<lastmod>/);
});

test("album pages summarise how the lists rank the album, in plain words", async () => {
  const { albumSummary } = await import("../src/pages/album.js");
  const kidA = await getAlbumView(fakeEnv(), "kid-a-radiohead");
  const text = albumSummary(kidA).join(" ");
  assert.match(text, new RegExp(`Kid A is #${kidA.rank} in the Bordawax Consensus Top 100`));
  assert.match(text, /The lists (disagree|broadly agree)/);
  assert.match(text, /#\d+ of \d+ Radiohead albums/);
  const html = await (await get("kid-a-radiohead")).text();
  assert.ok(html.includes(albumSummary(kidA)[0]), "summary is on the page");

  // A list that only covers 1996–2021 isn't counted as missing for a 1969 album.
  const abbey = albumSummary(await getAlbumView(fakeEnv(), "abbey-road-the-beatles")).join(" ");
  assert.doesNotMatch(abbey, /Pitchfork/);
});

test("every album has its own description of at most 160 characters", async () => {
  const descriptions = await Promise.all(Object.keys(albums).map(async (slug) => albumDescription(await getAlbumView(fakeEnv(), slug))));
  assert.ok(descriptions.every((d) => d.length <= 160));
  assert.equal(new Set(descriptions).size, descriptions.length);
});
