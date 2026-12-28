import { test } from "node:test";
import assert from "node:assert/strict";
import { createD1, createR2, repoAssets, signIn } from "./helpers/d1.mjs";

// Album suggestions: one open submission per album, the catalogue check, and imports
// closing every suggestion of the album.
const { default: worker } = await import("../src/worker.js");
const { invalidateCatalog } = await import("../src/catalog-db.js");
const { completeImport } = await import("../src/imports.js");

async function setup() {
  invalidateCatalog();
  const DB = createD1();
  const env = { DB, COVERS: createR2(), ASSETS: repoAssets };
  const now = Date.now();
  await DB.prepare("INSERT INTO albums (slug, title, artist, year, genre, created_at, updated_at) VALUES ('the-kinks-the-kinks', 'The Kinks', 'The Kinks', 1964, 'Rock', ?, ?)")
    .bind(now, now)
    .run();
  const alice = await signIn(DB, { id: "u1", handle: "alice", isAdmin: false });
  const bob = await signIn(DB, { id: "u2", handle: "bob", isAdmin: false });
  const call = (cookie, method, pathname, body) =>
    worker.fetch(
      new Request(`https://bordawax.com${pathname}`, {
        method,
        headers: { Cookie: cookie, Origin: "https://bordawax.com", "Content-Type": "application/json" },
        body: body ? JSON.stringify(body) : undefined,
      }),
      env
    );
  const suggest = (cookie, title, artist) => call(cookie, "POST", "/api/submissions", { title, artist });
  return { env, DB, alice, bob, call, suggest };
}

const count = async (DB) => (await DB.prepare("SELECT COUNT(*) AS n FROM album_submissions").first()).n;

test("a second suggestion of the same album reuses the first, whoever sends it", async () => {
  const { DB, alice, bob, suggest } = await setup();
  const first = await suggest(alice, "Hounds of Love", "Kate Bush");
  assert.equal(first.status, 201);
  const { submission } = await first.json();
  // Same user again (a double click) and another user with different spelling.
  for (const [who, title, artist] of [
    [alice, "Hounds of Love", "Kate Bush"],
    [bob, "hounds of love!", "KATE BUSH"],
  ]) {
    const res = await suggest(who, title, artist);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.existing, true);
    assert.equal(body.submission.id, submission.id);
  }
  assert.equal(await count(DB), 1);
});

test("simultaneous suggestions of one album leave a single submission", async () => {
  const { DB, alice, suggest } = await setup();
  const results = await Promise.all([suggest(alice, "Rio", "Duran Duran"), suggest(alice, "Rio", "Duran Duran")]);
  const ids = await Promise.all(results.map(async (r) => (await r.json()).submission.id));
  assert.equal(ids[0], ids[1]);
  assert.equal(await count(DB), 1);
});

test("albums already in the catalogue are refused even when spelt differently", async () => {
  const { DB, bob, suggest } = await setup();
  assert.equal((await suggest(bob, "The Kinks", "The Kinks")).status, 409);
  assert.equal((await suggest(bob, "the kinks!", "THE  KINKS")).status, 409);
  assert.equal(await count(DB), 0);
});

test("another reader can keep a shared pending suggestion on their own list", async () => {
  const { alice, bob, suggest, call } = await setup();
  const { submission } = await (await suggest(alice, "Hounds of Love", "Kate Bush")).json();
  const { list } = await (await call(bob, "POST", "/api/lists", { title: "Bob's list" })).json();
  const res = await call(bob, "PUT", `/api/lists/${list.id}/items`, { items: [{ submission: submission.id }] });
  assert.equal(res.status, 200, await res.clone().text());
  const { list: saved } = await (await call(bob, "GET", `/api/lists/${list.id}`)).json();
  assert.equal(saved.items.length, 1);
  assert.equal(saved.items[0].submission?.id ?? saved.items[0].submission, submission.id);
});

test("importing an album closes every open suggestion of it and moves their list entries", async () => {
  const { env, DB } = await setup();
  const now = Date.now();
  await DB.prepare("INSERT INTO album_submissions (id, submitted_by, title, artist, status, album_slug, created_at) VALUES ('s1', 'u1', 'Hounds of Love', 'Kate Bush', 'approved', 'hounds-of-love-kate-bush', ?)")
    .bind(now)
    .run();
  await DB.prepare("INSERT INTO album_submissions (id, submitted_by, title, artist, status, created_at) VALUES ('s2', 'u2', 'hounds of love', 'kate bush', 'pending', ?)")
    .bind(now + 1)
    .run();
  await DB.prepare("INSERT INTO lists (id, user_id, title, slug, created_at, updated_at) VALUES ('l2', 'u2', 'Bob', 'bob', ?, ?)").bind(now, now).run();
  await DB.prepare("INSERT INTO list_items (list_id, position, submission_id) VALUES ('l2', 1, 's2')").run();
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(null, { status: 202 }); // IndexNow
  try {
    await completeImport(env, { id: "s1", album_slug: "hounds-of-love-kate-bush" });
  } finally {
    globalThis.fetch = realFetch;
  }
  const subs = (await DB.prepare("SELECT id, status FROM album_submissions ORDER BY id").all()).results;
  assert.deepEqual(subs.map((s) => [s.id, s.status]), [
    ["s1", "imported"],
    ["s2", "imported"],
  ]);
  const item = await DB.prepare("SELECT album_slug, submission_id FROM list_items WHERE list_id = 'l2'").first();
  assert.deepEqual(item, { album_slug: "hounds-of-love-kate-bush", submission_id: null });
});

test("an admin can fix a typo in a suggestion, and the approved slug follows it", async () => {
  const { DB, alice, call, suggest } = await setup();
  const admin = await signIn(DB, { id: "a1", handle: "admin", isAdmin: true });
  const { submission } = await (await suggest(alice, "AM", "Artic Monkeys")).json();
  const edit = (who, body) => call(who, "PATCH", `/api/admin/submissions/${submission.id}`, body);

  assert.equal((await edit(alice, { artist: "Arctic Monkeys" })).status, 403);
  await DB.prepare("UPDATE album_submissions SET status = 'approved', album_slug = 'am-artic-monkeys' WHERE id = ?").bind(submission.id).run();

  const res = await edit(admin, { title: "AM", artist: "Arctic Monkeys", year: "2013" });
  assert.equal(res.status, 200);
  const row = await DB.prepare("SELECT title, artist, year, album_slug FROM album_submissions WHERE id = ?").bind(submission.id).first();
  assert.deepEqual({ ...row }, { title: "AM", artist: "Arctic Monkeys", year: 2013, album_slug: "am-arctic-monkeys" });

  assert.equal((await edit(admin, { year: "13" })).status, 400);
  assert.equal((await edit(admin, { artist: "" })).status, 400);
});

test("correcting a suggestion to an album already in the catalogue links it and moves list entries", async () => {
  const { DB, alice, call, suggest } = await setup();
  const admin = await signIn(DB, { id: "a1", handle: "admin", isAdmin: true });
  const { submission } = await (await suggest(alice, "The Kinks", "The Kincks")).json();
  await DB.prepare("UPDATE album_submissions SET status = 'approved', album_slug = 'the-kinks-the-kincks' WHERE id = ?").bind(submission.id).run();
  await DB.prepare("INSERT INTO lists (id, user_id, title, slug, created_at, updated_at) VALUES ('l1', 'u1', 'Mine', 'mine', 0, 0)").run();
  await DB.prepare("INSERT INTO list_items (list_id, position, submission_id) VALUES ('l1', 1, ?)").bind(submission.id).run();

  const res = await call(admin, "PATCH", `/api/admin/submissions/${submission.id}`, { title: "The Kinks", artist: "The Kinks" });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.linked, true);
  assert.equal(body.submission.albumSlug, "the-kinks-the-kinks");
  const sub = await DB.prepare("SELECT status, album_slug FROM album_submissions WHERE id = ?").bind(submission.id).first();
  assert.deepEqual({ ...sub }, { status: "imported", album_slug: "the-kinks-the-kinks" });
  const item = await DB.prepare("SELECT album_slug, submission_id FROM list_items WHERE list_id = 'l1'").first();
  assert.deepEqual({ ...item }, { album_slug: "the-kinks-the-kinks", submission_id: null });
});

test("a suggestion can't be edited while its import is running or after it is imported", async () => {
  const { DB, alice, call, suggest } = await setup();
  const admin = await signIn(DB, { id: "a1", handle: "admin", isAdmin: true });
  const { submission } = await (await suggest(alice, "Blue Lines", "Massive Atack")).json();
  await DB.prepare("UPDATE album_submissions SET status = 'approved', album_slug = 'blue-lines-massive-atack' WHERE id = ?").bind(submission.id).run();
  await DB.prepare("INSERT INTO import_jobs (submission_id, slug, status, attempts, created_at, updated_at) VALUES (?, 'blue-lines-massive-atack', 'queued', 0, ?, ?)")
    .bind(submission.id, Date.now(), Date.now())
    .run();
  const edit = () => call(admin, "PATCH", `/api/admin/submissions/${submission.id}`, { artist: "Massive Attack" });
  assert.equal((await edit()).status, 409);
  await DB.prepare("UPDATE import_jobs SET status = 'failed'").run();
  assert.equal((await edit()).status, 200);
  await DB.prepare("UPDATE album_submissions SET status = 'imported' WHERE id = ?").bind(submission.id).run();
  assert.equal((await edit()).status, 409);
});
