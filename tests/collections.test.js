import { test } from "node:test";
import assert from "node:assert/strict";
import { createD1, repoAssets, signIn } from "./helpers/d1.mjs";

// The record collection (Owned / Wish list): src/collections.js.
const { default: worker } = await import("../src/worker.js");
const { invalidateCatalog } = await import("../src/catalog-db.js");

async function setup() {
  invalidateCatalog();
  const DB = createD1();
  const now = Date.now();
  for (const slug of ["kid-a-radiohead", "abbey-road-the-beatles"]) {
    await DB.prepare(
      "INSERT INTO albums (slug, title, artist, year, genre, label, note, tracks_json, track_source, hidden, created_at, updated_at) VALUES (?, 'T', 'A', 2000, 'Rock', 'L', '', '[]', 'wikipedia', 0, ?, ?)"
    )
      .bind(slug, now, now)
      .run();
  }
  const fan = await signIn(DB, { id: "u1", handle: "fan", isAdmin: false });
  const other = await signIn(DB, { id: "u2", handle: "other", isAdmin: false });
  const env = { DB, ASSETS: repoAssets };
  const call = (method, path, body, cookie = fan) =>
    worker.fetch(
      new Request(`https://bordawax.com${path}`, {
        method,
        headers: { ...(cookie ? { Cookie: cookie } : {}), Origin: "https://bordawax.com", ...(body ? { "Content-Type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      }),
      env
    );
  return { DB, call, other };
}

test("Own it / Want it add an album to one collection, and owning it takes it off the wish list", async () => {
  const { call } = await setup();
  assert.equal((await call("PUT", "/api/collection/kid-a-radiohead", { kind: "wanted" })).status, 200);
  assert.equal((await call("PUT", "/api/collection/abbey-road-the-beatles", { kind: "owned" })).status, 200);
  let body = await (await call("GET", "/api/collection")).json();
  assert.deepEqual(body.owned.map((x) => x.album), ["abbey-road-the-beatles"]);
  assert.deepEqual(body.wanted.map((x) => x.album), ["kid-a-radiohead"]);

  await call("PUT", "/api/collection/kid-a-radiohead", { kind: "owned" });
  body = await (await call("GET", "/api/collection")).json();
  assert.deepEqual(body.owned.map((x) => x.album).sort(), ["abbey-road-the-beatles", "kid-a-radiohead"]);
  assert.deepEqual(body.wanted, []);

  assert.equal((await call("DELETE", "/api/collection/kid-a-radiohead")).status, 200);
  body = await (await call("GET", "/api/collection")).json();
  assert.deepEqual(body.owned.map((x) => x.album), ["abbey-road-the-beatles"]);
});

test("collections are per user, need sign-in, and only take catalogue albums and known kinds", async () => {
  const { call, other } = await setup();
  await call("PUT", "/api/collection/kid-a-radiohead", { kind: "owned" });
  const theirs = await (await call("GET", "/api/collection", null, other)).json();
  assert.deepEqual(theirs, { owned: [], wanted: [] });
  assert.equal((await call("GET", "/api/collection", null, null)).status, 401);
  assert.equal((await call("PUT", "/api/collection/kid-a-radiohead", { kind: "owned" }, null)).status, 401);
  assert.equal((await call("PUT", "/api/collection/not-an-album", { kind: "owned" })).status, 404);
  assert.equal((await call("PUT", "/api/collection/kid-a-radiohead", { kind: "stolen" })).status, 400);
});

test("collection changes are refused from other sites", async () => {
  const { DB } = await setup();
  const res = await worker.fetch(
    new Request("https://bordawax.com/api/collection/kid-a-radiohead", {
      method: "PUT",
      headers: { Cookie: "bw_session=token-u1", Origin: "https://evil.example", "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "owned" }),
    }),
    { DB, ASSETS: repoAssets }
  );
  assert.equal(res.status, 403);
});
