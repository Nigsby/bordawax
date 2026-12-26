import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Server-rendered list pages, run against the real data files.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const lists = JSON.parse(fs.readFileSync(path.join(root, "data/lists.json"), "utf8")).lists;
const baseline = JSON.parse(fs.readFileSync(path.join(root, "tests/fixtures/consensus-baseline.json"), "utf8"));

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

const { handleListPage, listTitle, listDescription } = await import("../src/pages/list.js");
const { getListView } = await import("../src/pages/catalog.js");

const get = (slug) => handleListPage(new Request(`https://bordawax.com/list/${slug}`), fakeEnv());
const ldBlocks = (html) => [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
const albumLinks = (html) => [...html.matchAll(/<a href="\/album\/([a-z0-9-]+)" class="block truncate/g)].map((m) => m[1]);

const SOURCES = { "apple-music": "bordawax-top-100", "rolling-stone": "rolling-stone", consequence: "consequence-of-sound", nme: "nme" };

test("each source list page shows that list in its own order, linking every album page", async () => {
  for (const [slug, key] of Object.entries(SOURCES)) {
    const res = await get(slug);
    assert.equal(res.status, 200, slug);
    const html = await res.text();
    assert.deepEqual(albumLinks(html), lists[key].ranks, slug);
    assert.match(html, new RegExp(`<link rel="canonical" href="https://bordawax.com/list/${slug}" />`));
    const [itemList] = ldBlocks(html);
    assert.equal(itemList["@type"], "ItemList");
    assert.equal(itemList.itemListElement.length, 100);
    assert.equal(itemList.itemListElement[0].url, `https://bordawax.com/album/${lists[key].ranks[0]}`);
  }
});

test("the consensus list page matches the archive's Top 100 exactly", async () => {
  const html = await (await get("consensus")).text();
  assert.deepEqual(albumLinks(html), baseline.equal.top);
});

test("Rolling Stone's page has a year in its heading and title", async () => {
  const html = await (await get("rolling-stone")).text();
  assert.match(html, /<h1[^>]*>Rolling Stone Top 100 Albums of All Time \(2023\)<\/h1>/);
  assert.match(html, /<title>Rolling Stone Top 100 Albums of All Time \(2023\) \| Bordawax<\/title>/);
});

test("titles and descriptions stay within search-result limits", async () => {
  for (const slug of ["consensus", ...Object.keys(SOURCES), "community"]) {
    const view = await getListView(fakeEnv(), slug);
    assert.ok(listTitle(view).length <= 66, `${slug} title`);
    assert.ok(listDescription(view).length <= 160, `${slug} description`);
  }
});

test("an unpublished Community page explains itself and is noindex; unknown lists 404", async () => {
  const res = await get("community");
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /<meta name="robots" content="noindex" \/>/);
  assert.match(html, /Not published yet/);
  assert.equal((await get("not-a-list")).status, 404);
  const slash = await handleListPage(new Request("https://bordawax.com/list/nme/"), fakeEnv());
  assert.equal(slash.status, 301);
});

test("source pages state facts unique to the list", async () => {
  const view = await getListView(fakeEnv(), "nme");
  const others = Object.keys(lists).filter((k) => k !== "nme").flatMap((k) => lists[k].ranks);
  const expectedOnly = lists.nme.ranks.filter((s) => !others.includes(s));
  assert.deepEqual(view.stats.onlyHere.map((a) => a.slug), expectedOnly);
  const html = await (await get("nme")).text();
  assert.match(html, new RegExp(`${expectedOnly.length} appear on no other list`));
});

test("the BBC Radio 2 page: its own heading, the vote's rules, and only albums in the catalogue, in BBC order", async () => {
  const res = await get("bbc-radio-2");
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /BBC Radio 2 Top 100 Favourite Albums \(2013\)/);
  assert.doesNotMatch(html, /Favourite Albums Top 100/);
  assert.match(html, /counted down on 1 April 2013/);
  assert.match(html, /one album per artist and studio albums only/);
  // The static albums.json predates the 71 BBC imports: those are left out, not shown blank.
  const known = new Set(Object.keys(JSON.parse(fs.readFileSync(path.join(root, "data/albums.json"), "utf8")).albums));
  const expected = lists["bbc-radio-2"].ranks.filter((s) => known.has(s));
  assert.ok(expected.length > 0 && expected.length < 100);
  assert.deepEqual(albumLinks(html), expected);
  const view = await getListView(fakeEnv(), "bbc-radio-2");
  assert.deepEqual(view.albums.map((a) => a.rank), expected.map((s) => lists["bbc-radio-2"].ranks.indexOf(s) + 1));
});
