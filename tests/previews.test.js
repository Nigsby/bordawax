import { test } from "node:test";
import assert from "node:assert/strict";
import { createD1, repoAssets } from "./helpers/d1.mjs";
import { matchPreviews, normTitle } from "../src/previews.js";

// Apple Music track previews (src/previews.js).
const { default: worker } = await import("../src/worker.js");
const { invalidateCatalog } = await import("../src/catalog-db.js");

const apple = (trackName, trackNumber, previewUrl = `https://audio.example/${trackNumber}.m4a`, discNumber = 1) => ({
  wrapperType: "track",
  trackName,
  trackNumber,
  discNumber,
  previewUrl,
});

test("normTitle drops remaster and version suffixes", () => {
  assert.equal(normTitle("Here Comes the Sun - Remastered 2009"), "here comes the sun");
  assert.equal(normTitle("Hey Jude (Single Version)"), "hey jude");
  assert.equal(normTitle("Rock & Roll [Live]"), "rock and roll");
  assert.equal(normTitle("Café"), "cafe");
  assert.equal(normTitle("I'll Go Crazy (Live At The Apollo Theater/1962)"), "i ll go crazy");
});

test("matchPreviews matches by title, then by similar title at the same position", () => {
  const ours = [{ title: "Come Together" }, { title: "Something" }, { title: "Oh! Darling" }];
  const tracks = [apple("Oh! Darling - 2019 Mix", 3), apple("Come Together - Remastered", 1), apple("Something (in the way)", 2)];
  assert.deepEqual(matchPreviews(ours, tracks), ["https://audio.example/1.m4a", "https://audio.example/2.m4a", "https://audio.example/3.m4a"]);
});

test("matchPreviews leaves unmatched tracks null and ignores tracks without previews", () => {
  const ours = [{ title: "Intro" }, { title: "Totally Different" }];
  const tracks = [apple("Intro", 1, null), apple("Unrelated Song", 2)];
  assert.deepEqual(matchPreviews(ours, tracks), [null, null]);
});

async function setup(appleId) {
  invalidateCatalog();
  const DB = createD1();
  const now = Date.now();
  const tracks = JSON.stringify([{ number: 1, title: "Come Together" }, { number: 2, title: "Something" }]);
  await DB.prepare(
    "INSERT INTO albums (slug, title, artist, year, genre, label, note, tracks_json, track_source, hidden, apple_id, created_at, updated_at) VALUES ('abbey-road-the-beatles', 'Abbey Road', 'The Beatles', 1969, 'Rock', 'Apple', '', ?, 'wikipedia', 0, ?, ?, ?)"
  )
    .bind(tracks, appleId, now, now)
    .run();
  const env = { DB, ASSETS: repoAssets };
  return () => worker.fetch(new Request("https://bordawax.com/api/albums/abbey-road-the-beatles/previews"), env, { waitUntil() {} });
}

function withFetch(impl, fn) {
  const real = globalThis.fetch;
  globalThis.fetch = impl;
  return fn().finally(() => (globalThis.fetch = real));
}

test("previews API returns matched previews and the Apple album link", async () => {
  const get = await setup("1441164426");
  await withFetch(
    async (url) => {
      assert.match(String(url), /itunes\.apple\.com\/lookup\?id=1441164426/);
      return Response.json({
        results: [{ wrapperType: "collection", collectionViewUrl: "https://music.apple.com/gb/album/abbey-road/1441164426" }, apple("Something", 2), apple("Come Together", 1)],
      });
    },
    async () => {
      const body = await (await get()).json();
      assert.equal(body.appleUrl, "https://music.apple.com/gb/album/abbey-road/1441164426");
      assert.equal(body.appleId, "1441164426");
      assert.deepEqual(body.previews, ["https://audio.example/1.m4a", "https://audio.example/2.m4a"]);
      assert.match(body.spotifyUrl, /^https:\/\/open\.spotify\.com\/search\//);
    }
  );
});

test("previews API still returns links when Apple is down", async () => {
  const get = await setup("1441164426");
  await withFetch(
    async () => new Response("down", { status: 503 }),
    async () => {
      const res = await get();
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.appleUrl, "https://music.apple.com/album/1441164426");
      assert.deepEqual(body.previews, []);
    }
  );
});

test("previews API falls back to an Apple Music search without an apple_id", async () => {
  const get = await setup(null);
  await withFetch(
    async () => assert.fail("no lookup without an apple_id"),
    async () => {
      const body = await (await get()).json();
      assert.equal(body.appleUrl, "https://music.apple.com/search?term=Abbey%20Road%20The%20Beatles");
      assert.deepEqual(body.previews, []);
    }
  );
});
