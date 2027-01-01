import { test } from "node:test";
import assert from "node:assert/strict";
import { createD1, createR2, png, repoAssets } from "./helpers/d1.mjs";

// The catalogue in D1 + R2: /api/catalog, album details, /media covers, the
// server-rendered pages reading D1, and the static fallback while the table is empty.
const { default: worker } = await import("../src/worker.js");
const { invalidateCatalog, upsertAlbumStatement } = await import("../src/catalog-db.js");

const TRACKS = [{ number: 1, title: "Only Song", duration: "3:33", writer: "Jo Writer", credit: "Writer" }];
const PERSONNEL = { musicians: [{ name: "Jo Writer", roles: "Vocals" }], production: [] };

async function seededEnv() {
  invalidateCatalog();
  const DB = createD1();
  const COVERS = createR2();
  const now = Date.UTC(2026, 11, 20);
  const insert = (slug, title, artist, extra = {}) =>
    DB.prepare(
      `INSERT INTO albums (slug, title, artist, year, genre, label, note, cover_key, cover_width, cover_height, tracks_json, personnel_json, track_source, hidden, created_at, updated_at)
       VALUES (?, ?, ?, 1999, 'Rock', 'Label', 'A note.', ?, 640, 640, ?, ?, 'wikipedia', ?, ?, ?)`
    )
      .bind(slug, title, artist, extra.cover ?? null, JSON.stringify(TRACKS), JSON.stringify(PERSONNEL), extra.hidden ? 1 : 0, now, extra.updated ?? now)
      .run();
  await insert("abbey-road-the-beatles", "Abbey Road", "The Beatles", { cover: "covers/0123456789abcdef.png" });
  await insert("only-in-d1-new-artist", "Only In D1", "New Artist", { cover: "covers/fedcba9876543210.png", updated: now + 86_400_000 });
  await insert("hidden-album-someone", "Hidden Album", "Someone", { hidden: true });
  await COVERS.put("covers/0123456789abcdef.png", png(640, 640, 100), { httpMetadata: { contentType: "image/png" } });
  return { DB, COVERS, ASSETS: repoAssets };
}

const get = (env, pathname, init) => worker.fetch(new Request(`https://bordawax.com${pathname}`, init), env);

test("/api/catalog lists visible D1 albums in the albums.json shape with cover URLs", async () => {
  const env = await seededEnv();
  const res = await get(env, "/api/catalog");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Cache-Control"), "public, max-age=60");
  const body = await res.json();
  assert.equal(body.updated, "2026-12-21");
  assert.deepEqual(Object.keys(body.albums).sort(), ["abbey-road-the-beatles", "only-in-d1-new-artist"]);
  assert.deepEqual(body.albums["abbey-road-the-beatles"], {
    title: "Abbey Road",
    artist: "The Beatles",
    year: 1999,
    genre: "Rock",
    label: "Label",
    note: "A note.",
    cover: "/media/covers/0123456789abcdef.png",
    thumb: null,
    version: Date.UTC(2026, 11, 20),
  });
});

test("/api/albums/<slug>/details returns the track-file shape, 404 for unknown or hidden albums", async () => {
  const env = await seededEnv();
  const res = await get(env, "/api/albums/only-in-d1-new-artist/details");
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { slug: "only-in-d1-new-artist", source: "wikipedia", tracks: TRACKS, personnel: PERSONNEL });
  assert.equal((await get(env, "/api/albums/hidden-album-someone/details")).status, 404);
  assert.equal((await get(env, "/api/albums/nope/details")).status, 404);
});

test("/media/covers serves R2 objects immutably with ETag, HEAD and 304; 404 otherwise", async () => {
  const env = await seededEnv();
  const res = await get(env, "/media/covers/0123456789abcdef.png");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Content-Type"), "image/png");
  assert.equal(res.headers.get("Cache-Control"), "public, max-age=31536000, immutable");
  const etag = res.headers.get("ETag");
  assert.ok(etag);
  assert.equal((await res.arrayBuffer()).byteLength, 133);
  const head = await get(env, "/media/covers/0123456789abcdef.png", { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get("Content-Length"), "133");
  assert.equal((await get(env, "/media/covers/0123456789abcdef.png", { headers: { "If-None-Match": etag } })).status, 304);
  assert.equal((await get(env, "/media/covers/fedcba9876543210.png")).status, 404);
  assert.equal((await get(env, "/media/covers/../secret.png")).status, 404);
  assert.equal((await get(env, "/media/other/0123456789abcdef.png")).status, 404);
  assert.equal((await get(env, "/media/covers/0123456789abcdef.png", { method: "POST" })).status, 405);
});

test("album pages and the sitemap read albums, tracks and covers from D1", async () => {
  const env = await seededEnv();
  const res = await get(env, "/album/only-in-d1-new-artist");
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /<h1[^>]*>Only In D1<\/h1>/);
  assert.match(html, /Only Song/);
  assert.match(html, /<meta property="og:image" content="https:\/\/bordawax\.com\/media\/covers\/fedcba9876543210\.png" \/>/);
  // Albums only in the static files, and hidden albums, are not in the D1 catalogue.
  assert.equal((await get(env, "/album/kid-a-radiohead")).status, 404);
  assert.equal((await get(env, "/album/hidden-album-someone")).status, 404);
  const abbey = await (await get(env, "/album/abbey-road-the-beatles")).text();
  assert.match(abbey, /\/media\/covers\/0123456789abcdef\.png/);
  const sitemap = await (await get(env, "/sitemap.xml")).text();
  assert.match(sitemap, /\/album\/only-in-d1-new-artist/);
  assert.doesNotMatch(sitemap, /hidden-album-someone|kid-a-radiohead/);
});

test("with an empty albums table everything falls back to the static files", async () => {
  invalidateCatalog();
  const env = { DB: createD1(), COVERS: createR2(), ASSETS: repoAssets };
  const body = await (await get(env, "/api/catalog")).json();
  assert.equal(Object.keys(body.albums).length, 195);
  assert.equal(body.albums["kid-a-radiohead"].cover, null);
  const details = await (await get(env, "/api/albums/kid-a-radiohead/details")).json();
  assert.equal(details.source, "wikipedia");
  assert.ok(details.tracks.length > 5);
  const html = await (await get(env, "/album/kid-a-radiohead")).text();
  assert.match(html, /\/assets\/covers\/kid-a-radiohead\.(jpg|png)/);
});

test("list validation (getCatalog) uses the D1 catalogue", async () => {
  const { getCatalog } = await import("../src/routes.js");
  const env = await seededEnv();
  const slugs = await getCatalog(env);
  assert.ok(slugs.has("only-in-d1-new-artist"));
  assert.equal(slugs.has("hidden-album-someone"), false);
  assert.equal(slugs.has("kid-a-radiohead"), false);
});

test("the front end prefers catalogue covers and falls back to static ones", async () => {
  const { getCoverUrl, getVerifiedCoverUrl } = await import("../js/art.js");
  assert.equal(getVerifiedCoverUrl({ title: "Abbey Road", artist: "The Beatles", cover: "/media/covers/x.png" }), "/media/covers/x.png");
  assert.equal(getCoverUrl({ title: "Abbey Road", artist: "The Beatles", cover: null }), "./assets/covers/abbey-road-the-beatles.jpg");
});

test("upsertAlbumStatement stores apple_id and a null one keeps the existing match", async () => {
  const env = await seededEnv();
  const album = { slug: "abbey-road-the-beatles", title: "Abbey Road", artist: "The Beatles", details: { source: "wikipedia", tracks: TRACKS } };
  await upsertAlbumStatement(env, { ...album, appleId: "1441164426" }).run();
  const row = () => env.DB.prepare("SELECT apple_id FROM albums WHERE slug = ?").bind(album.slug).first();
  assert.equal((await row()).apple_id, "1441164426");
  await upsertAlbumStatement(env, album).run();
  assert.equal((await row()).apple_id, "1441164426");
  await upsertAlbumStatement(env, { ...album, slug: "new-one-someone", appleId: "12345" }).run();
  assert.equal((await env.DB.prepare("SELECT apple_id FROM albums WHERE slug = 'new-one-someone'").first()).apple_id, "12345");
});

test("displaySubgenres drops tags that repeat the site genre and keeps at most four", async () => {
  const { displaySubgenres } = await import("../src/catalog-db.js");
  assert.deepEqual(displaySubgenres(JSON.stringify(["Soul", "Progressive soul", "Psychedelic soul", "R&B"]), "R&B/Soul"), ["Progressive soul", "Psychedelic soul"]);
  assert.deepEqual(displaySubgenres(JSON.stringify(["Pop music", "Art pop"]), "Pop"), ["Art pop"]);
  assert.deepEqual(displaySubgenres(JSON.stringify(["A", "B", "C", "D", "E"]), "Rock"), ["A", "B", "C", "D"]);
  assert.deepEqual(displaySubgenres(null, "Rock"), []);
  assert.deepEqual(displaySubgenres("not json", "Rock"), []);
});

test("subgenres stored on an album reach /api/catalog and the album page", async () => {
  const env = await seededEnv();
  await env.DB.prepare("UPDATE albums SET subgenres_json = ? WHERE slug = 'abbey-road-the-beatles'").bind(JSON.stringify(["Rock", "Pop rock", "Art rock"])).run();
  invalidateCatalog();
  const body = await (await worker.fetch(new Request("https://bordawax.com/api/catalog"), env)).json();
  assert.deepEqual(body.albums["abbey-road-the-beatles"].subgenres, ["Pop rock", "Art rock"]);
  const html = await (await worker.fetch(new Request("https://bordawax.com/album/abbey-road-the-beatles"), env)).text();
  assert.match(html, /Pop rock <span aria-hidden="true">&middot;<\/span> Art rock/);
  assert.match(html, /"genre":\["Rock","Pop rock","Art rock"\]/);
});

test("album pages put the tracks, credits, rankings and comments in tabs, all in the page", async () => {
  const env = await seededEnv();
  const html = await (await get(env, "/album/only-in-d1-new-artist")).text();
  const tabs = [...html.matchAll(/<button type="button" role="tab" id="tab-(\w+)" aria-controls="(\w+)"/g)].map((m) => [m[1], m[2]]);
  assert.deepEqual(tabs, [["tracks", "tracks"], ["credits", "credits"], ["rankings", "rankings"], ["comments", "comments"]]);
  for (const [id] of tabs) assert.match(html, new RegExp(`<div id="${id}" role="tabpanel" aria-labelledby="tab-${id}"`));
  // Every panel's content is in the HTML (search engines, no-JavaScript readers).
  for (const heading of ["Tracklist", "Musicians", "Rankings", "Comments"]) assert.match(html, new RegExp(`<h2 data-panel-heading[^>]*>${heading}</h2>`));
  assert.match(html, /Only Song/);
  assert.match(html, /Jo Writer/);
  // The tab bar only appears once js/album-tabs.js runs.
  assert.match(html, /<div data-tablist role="tablist" aria-label="About this album" class="hidden /);
  assert.match(html, /<script type="module" src="\/js\/album-tabs.js"><\/script>/);
  assert.match(html, /<a href="#rankings" data-tab-link/);
});
