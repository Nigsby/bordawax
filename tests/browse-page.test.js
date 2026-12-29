import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Browse pages (/best, /best/<decade|year|genre>, /artist/<artist>), run against the real data files.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const albums = JSON.parse(fs.readFileSync(path.join(root, "data/albums.json"), "utf8")).albums;

function fakeEnv() {
  return {
    ASSETS: {
      async fetch(url) {
        const file = path.join(root, decodeURIComponent(new URL(url).pathname));
        if (!file.startsWith(root) || !fs.existsSync(file)) return new Response("Not found", { status: 404 });
        return new Response(fs.readFileSync(file));
      },
    },
    DB: { prepare: () => ({ bind() { return this; }, first: async () => null, all: async () => ({ results: [] }) }) },
  };
}

const { handleBrowsePage, browseTitle, browseDescription } = await import("../src/pages/browse.js");
const { getBrowseView, getBrowseIndex, getAlbumView, BROWSE_MIN, sitemapEntries } = await import("../src/pages/catalog.js");
const { handleAlbumPage } = await import("../src/pages/album.js");
const { CATALOG } = await import("../js/data.js");

const get = (p) => handleBrowsePage(new Request(`https://bordawax.com${p}`), fakeEnv());
const albumLinks = (html) => [...html.matchAll(/<a href="\/album\/([a-z0-9-]+)" class="block truncate/g)].map((m) => m[1]);
const score = (slug) => CATALOG.get(slug).consensusScore;
const count = (pred) => Object.values(albums).filter(pred).length;

test("a decade page lists every album of that decade, best consensus score first", async () => {
  const res = await get("/best/1970s");
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /<h1[^>]*>The Best Albums of the 1970s<\/h1>/);
  assert.match(html, /<link rel="canonical" href="https:\/\/bordawax.com\/best\/1970s" \/>/);
  const slugs = albumLinks(html);
  assert.equal(slugs.length, count((a) => a.year >= 1970 && a.year < 1980));
  assert.ok(slugs.every((s) => albums[s].year >= 1970 && albums[s].year < 1980));
  for (let i = 1; i < slugs.length; i++) assert.ok(score(slugs[i - 1]) >= score(slugs[i]), `${slugs[i - 1]} before ${slugs[i]}`);
});

test("year, genre and artist pages exist only above their minimum size", async () => {
  const byYear = new Map();
  for (const a of Object.values(albums)) if (a.year) byYear.set(a.year, (byYear.get(a.year) || 0) + 1);
  const big = [...byYear].find(([, n]) => n >= BROWSE_MIN.year);
  const small = [...byYear].find(([, n]) => n < BROWSE_MIN.year);
  assert.equal((await get(`/best/${big[0]}`)).status, 200, `year ${big[0]}`);
  assert.equal((await get(`/best/${small[0]}`)).status, 404, `year ${small[0]}`);

  const hipHop = await get("/best/hip-hop");
  assert.equal(hipHop.status, 200);
  const hipHopSlugs = albumLinks(await hipHop.text());
  assert.equal(hipHopSlugs.length, count((a) => a.genre === "Hip-Hop"));

  const radiohead = await get("/artist/radiohead");
  assert.equal(radiohead.status, 200);
  const html = await radiohead.text();
  assert.match(html, /<h1[^>]*>Radiohead Albums Ranked<\/h1>/);
  assert.ok(albumLinks(html).every((s) => albums[s].artist === "Radiohead"));
  assert.equal(albumLinks(html).length, count((a) => a.artist === "Radiohead"));
});

test("paths must match the page type, and unknown pages are noindex 404s", async () => {
  for (const p of ["/best/radiohead", "/artist/1977", "/artist/hip-hop", "/best/no-such-thing", "/artist/nobody-at-all"]) {
    const res = await get(p);
    assert.equal(res.status, 404, p);
    assert.match(await res.text(), /<meta name="robots" content="noindex" \/>/, p);
  }
  const slash = await get("/best/1970s/");
  assert.equal(slash.status, 301);
  assert.equal(slash.headers.get("Location"), "https://bordawax.com/best/1970s");
});

test("the /best index links every browse page, and the sitemap lists them", async () => {
  const index = await getBrowseIndex(fakeEnv());
  const all = [...index.decades, ...index.genres, ...index.years, ...index.artists].map((p) => p.path);
  assert.ok(all.length > 20);
  const html = await (await get("/best")).text();
  for (const p of all) assert.ok(html.includes(`href="${p}"`), p);
  const { browse } = await sitemapEntries(fakeEnv());
  assert.deepEqual(browse, ["/best", ...all.slice().sort()]);
});

test("titles and descriptions stay within search-result limits", async () => {
  const index = await getBrowseIndex(fakeEnv());
  for (const p of [...index.decades, ...index.genres, ...index.years, ...index.artists]) {
    const view = await getBrowseView(fakeEnv(), p.path);
    assert.ok(browseTitle(view).length <= 65, browseTitle(view));
    assert.ok(browseDescription(view).length <= 160, browseDescription(view));
  }
});

test("album pages link to their year, decade, genre and artist pages, which all exist", async () => {
  const view = await getAlbumView(fakeEnv(), "ok-computer-radiohead");
  const paths = view.browse.map((b) => b.path);
  assert.ok(paths.includes("/best/1990s"));
  assert.ok(paths.includes("/artist/radiohead"));
  const html = await (await handleAlbumPage(new Request("https://bordawax.com/album/ok-computer-radiohead"), fakeEnv())).text();
  assert.match(html, /Explore more/);
  for (const p of paths) {
    assert.ok(html.includes(`href="${p}"`), p);
    assert.equal((await get(p)).status, 200, p);
  }
});
