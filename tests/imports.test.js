import { test } from "node:test";
import assert from "node:assert/strict";
import { createD1, createR2, png, repoAssets, signIn } from "./helpers/d1.mjs";

// One-click imports: approving queues a job; the queue consumer imports the album
// (mocked Wikipedia, iTunes and image downloads), or fails / retries.
const { default: worker } = await import("../src/worker.js");
const { invalidateCatalog } = await import("../src/catalog-db.js");
const { io } = await import("../src/importer/wikipedia.js");
const { MAX_ATTEMPTS, processImportJob } = await import("../src/imports.js");

io.sleep = async () => {};

const PAGE = `{{Infobox album
| name     = Test Album
| type     = studio
| artist   = [[Test Artist]]
| cover    = Test Album cover.png
| released = {{Start date|1999|5|1}}
}}
'''''Test Album''''' is an album.

==Track listing==
All tracks written by [[Jo Writer]] and [[Sam Smith (musician)|Sam Smith]], except where noted.
{{Track listing
| headline = Side one
| title1   = Opening
| length1  = 3:01
| title2   = [[Second Song]]
| writer2  = Jo Writer
| length2  = 4:12
}}
{{Track listing
| headline = Bonus tracks
| title1   = Leftover
| length1  = 2:00
}}

==Personnel==
* Jo Writer – vocals, guitar
* Sam Smith – bass
;Technical
* Pat Producer – production

==References==
`;

/** Routes the importer's requests; `overrides` replace individual handlers. */
function mockFetch(overrides = {}) {
  const calls = [];
  const jsonRes = (data) => new Response(JSON.stringify(data), { headers: { "Content-Type": "application/json" } });
  const routes = {
    parse: (page) =>
      page === "Test Album (Test Artist album)" ? jsonRes({ parse: { title: "Test Album", wikitext: { "*": PAGE } } }) : jsonRes({ error: { code: "missingtitle" } }),
    // The submission is typed in lower case, so it's found by search, as on Wikipedia.
    search: () => jsonRes({ query: { search: [{ title: "Unrelated" }, { title: "Test Album (Test Artist album)" }] } }),
    imageinfo: () => jsonRes({ query: { pages: { 1: { imageinfo: [{ url: "https://upload.wikimedia.org/wikipedia/en/test.png" }] } } } }),
    itunes: () =>
      jsonRes({
        results: [
          { wrapperType: "collection", collectionName: "Test Album (Deluxe Edition)", artistName: "Test Artist", artworkUrl100: "https://is1.mzstatic.com/deluxe/100x100bb.jpg", releaseDate: "2019-01-01T00:00:00Z" },
          { wrapperType: "collection", collectionName: "Test Album", artistName: "Test Artist", artworkUrl100: "https://is1.mzstatic.com/a/100x100bb.jpg", releaseDate: "1999-05-01T00:00:00Z" },
        ],
      }),
    image: (u) => new Response(String(u).includes("250x250bb") ? png(250, 250) : png(1000, 1000)),
    ...overrides,
  };
  io.fetch = async (url) => {
    const u = new URL(url);
    calls.push(u.href);
    if (u.host === "en.wikipedia.org") {
      const p = u.searchParams;
      if (p.get("action") === "parse") return routes.parse(p.get("page"));
      if (p.get("list") === "search") return routes.search();
      if (p.get("prop") === "imageinfo") return routes.imageinfo();
    }
    if (u.host === "itunes.apple.com") return routes.itunes(u);
    return routes.image(u);
  };
  return calls;
}

async function setup({ queue = true } = {}) {
  invalidateCatalog();
  const DB = createD1();
  const sent = [];
  const env = {
    DB,
    COVERS: createR2(),
    ASSETS: repoAssets,
    ...(queue ? { IMPORT_QUEUE: { send: async (body) => sent.push(body) } } : {}),
  };
  // The catalogue has been migrated into D1 (one album is enough here).
  const now = Date.now();
  await DB.prepare("INSERT INTO albums (slug, title, artist, year, genre, created_at, updated_at) VALUES ('abbey-road-the-beatles', 'Abbey Road', 'The Beatles', 1969, 'Rock', ?, ?)")
    .bind(now, now)
    .run();
  const admin = await signIn(DB);
  await DB.prepare("INSERT INTO users (id, handle, name, created_at) VALUES ('u2', 'fan', 'Fan', ?)").bind(now).run();
  await DB.prepare("INSERT INTO album_submissions (id, submitted_by, title, artist, year, status, created_at) VALUES ('sub1', 'u2', 'test album', 'test artist', NULL, 'pending', ?)")
    .bind(now)
    .run();
  await DB.prepare("INSERT INTO lists (id, user_id, title, slug, created_at, updated_at) VALUES ('l1', 'u2', 'Mine', 'mine', ?, ?)").bind(now, now).run();
  await DB.prepare("INSERT INTO list_items (list_id, position, submission_id) VALUES ('l1', 1, 'sub1')").run();
  const call = (method, pathname, body) =>
    worker.fetch(
      new Request(`https://bordawax.com${pathname}`, {
        method,
        headers: { Cookie: admin, Origin: "https://bordawax.com", ...(body ? { "Content-Type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      }),
      env
    );
  const approve = () => call("POST", "/api/admin/submissions/sub1/approve", { albumSlug: "test-album-test-artist", genre: "Rock", label: "Test Records", note: "A test album." });
  return { env, DB, sent, call, approve };
}

const job = (DB, id) => DB.prepare("SELECT * FROM import_jobs WHERE id = ?").bind(id).first();

test("approving a submission creates a queued import job and sends it to the queue", async () => {
  const { DB, sent, approve, call } = await setup();
  const res = await approve();
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body.job, { id: 1, status: "queued" });
  assert.deepEqual(sent, [{ jobId: 1 }]);
  const row = await job(DB, 1);
  assert.equal(row.submission_id, "sub1");
  assert.equal(row.slug, "test-album-test-artist");
  assert.equal(row.created_by, "admin1");
  // A second start while one is queued is refused; the admin list shows the job.
  assert.equal((await call("POST", "/api/admin/imports/sub1")).status, 409);
  const list = await (await call("GET", "/api/admin/imports")).json();
  assert.equal(list.submissions.length, 1);
  assert.equal(list.submissions[0].job.status, "queued");
  assert.equal(list.recentJobs[0].slug, "test-album-test-artist");
});

test("an imported row shows the job that did the import, not a later failed duplicate", async () => {
  const { DB, call } = await setup();
  const now = Date.now();
  await DB.prepare("UPDATE album_submissions SET status = 'imported', album_slug = 'test-album-test-artist', reviewed_at = ?, imported_at = ? WHERE id = 'sub1'").bind(now, now).run();
  for (const [status, error] of [["done", null], ["failed", "Submission is imported, not approved"]]) {
    await DB.prepare("INSERT INTO import_jobs (submission_id, slug, status, attempts, error, created_at, updated_at) VALUES ('sub1', 'test-album-test-artist', ?, 1, ?, ?, ?)")
      .bind(status, error, now, now)
      .run();
  }
  const list = await (await call("GET", "/api/admin/imports")).json();
  const row = list.submissions.find((x) => x.id === "sub1");
  assert.equal(row.job.status, "done");
  assert.equal(row.job.error, null);
});

test("recent jobs skip failed runs a later run replaced, and albums without an Apple match are listed", async () => {
  const { DB, call } = await setup();
  const now = Date.now();
  for (const [status, error] of [["failed", "cover is too small"], ["failed", "cover is too small"], ["done", null]]) {
    await DB.prepare("INSERT INTO import_jobs (submission_id, slug, status, attempts, error, created_at, updated_at) VALUES ('sub1', 'test-album-test-artist', ?, 1, ?, ?, ?)")
      .bind(status, error, now, now)
      .run();
  }
  await DB.prepare("INSERT INTO import_jobs (submission_id, slug, status, attempts, error, created_at, updated_at) VALUES ('sub2', 'other-album', 'failed', 1, 'no tracks', ?, ?)")
    .bind(now, now)
    .run();
  await DB.prepare(
    "INSERT INTO albums (slug, title, artist, year, genre, label, note, tracks_json, track_source, hidden, apple_id, cover_width, created_at, updated_at) VALUES ('no-apple', 'No Apple', 'Someone', 1990, 'Rock', 'L', '', '[]', 'wikipedia', 0, NULL, 300, ?, ?), ('has-apple', 'Has Apple', 'Someone', 1990, 'Rock', 'L', '', '[]', 'wikipedia', 0, '123456', 1000, ?, ?)"
  )
    .bind(now, now, now, now)
    .run();
  const list = await (await call("GET", "/api/admin/imports")).json();
  assert.deepEqual(
    list.recentJobs.map((j) => [j.slug, j.status]),
    [["other-album", "failed"], ["test-album-test-artist", "done"]],
    "the latest failure still shows; failures followed by a later run don't"
  );
  const noApple = list.noApple.map((a) => a.slug);
  assert.ok(noApple.includes("no-apple"));
  assert.ok(!noApple.includes("has-apple"));
  assert.equal(list.noApple.find((a) => a.slug === "no-apple").coverWidth, 300);
});

test("the Apple match found in the browser is stored with the import job", async () => {
  const { DB, call } = await setup();
  const res = await call("POST", "/api/admin/submissions/sub1/approve", {
    albumSlug: "test-album-test-artist",
    genre: "Rock",
    label: "Test Records",
    note: "A test album.",
    apple: { appleId: "1586832328", artworkUrl: "https://is1-ssl.mzstatic.com/a/1000x1000bb.jpg", source: "iTunes: X - Y", junk: "dropped" },
  });
  assert.equal(res.status, 200);
  const row = await job(DB, 1);
  assert.deepEqual(JSON.parse(row.apple_json), { appleId: "1586832328", artworkUrl: "https://is1-ssl.mzstatic.com/a/1000x1000bb.jpg", source: "iTunes: X - Y" });
});

test("import admin routes are admin-only and same-origin", async () => {
  const { env, DB } = await setup();
  const fan = await signIn(DB, { id: "u3", handle: "other", isAdmin: false });
  const req = (method, headers) => worker.fetch(new Request("https://bordawax.com/api/admin/imports/sub1", { method, headers }), env);
  assert.equal((await req("POST", { Cookie: fan, Origin: "https://bordawax.com" })).status, 403);
  assert.equal((await req("POST", { Origin: "https://evil.example" })).status, 403);
  assert.equal((await worker.fetch(new Request("https://bordawax.com/api/admin/imports", { headers: { Cookie: fan } }), env)).status, 403);
});

test("without a queue binding approval still works and no job is created", async () => {
  const { DB, sent, approve } = await setup({ queue: false });
  const body = await (await approve()).json();
  assert.equal(body.job, null);
  assert.equal(sent.length, 0);
  assert.equal((await DB.prepare("SELECT COUNT(*) AS n FROM import_jobs").first()).n, 0);
});

test("a queued job imports the album: D1 row, R2 cover, list items converted, IndexNow", async () => {
  const { env, DB, approve } = await setup();
  await approve();
  const calls = mockFetch();
  const indexNow = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => (indexNow.push([String(url), JSON.parse(init.body)]), new Response(null, { status: 202 }));
  const acked = [];
  try {
    await worker.queue({ messages: [{ body: { jobId: 1 }, ack: () => acked.push("ack"), retry: () => acked.push("retry") }] }, env);
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.deepEqual(acked, ["ack"]);
  const row = await job(DB, 1);
  assert.equal(row.status, "done", row.error);
  assert.equal(row.attempts, 1);
  assert.ok(row.finished_at);
  assert.deepEqual(JSON.parse(row.warnings_json), []);

  const album = await DB.prepare("SELECT * FROM albums WHERE slug = 'test-album-test-artist'").first();
  // Wikipedia's capitalisation replaces the lower-case submission; the year comes from the infobox.
  assert.equal(album.title, "Test Album");
  assert.equal(album.artist, "Test Artist");
  assert.equal(album.year, 1999);
  assert.equal(album.genre, "Rock");
  assert.match(album.cover_key, /^covers\/[0-9a-f]{16}\.png$/);
  assert.equal(album.cover_width, 1000);
  assert.equal(album.cover_source, "iTunes: Test Artist - Test Album");
  assert.equal(album.track_source, "wikipedia");
  assert.deepEqual(JSON.parse(album.tracks_json), [
    { number: 1, title: "Opening", duration: "3:01", writer: "Jo Writer, Sam Smith", credit: "Writer–Smith" },
    { number: 2, title: "Second Song", duration: "4:12", writer: "Jo Writer", credit: "Writer" },
  ]);
  assert.deepEqual(JSON.parse(album.personnel_json), {
    musicians: [
      { name: "Jo Writer", roles: "Vocals, guitar" },
      { name: "Sam Smith", roles: "Bass" },
    ],
    production: [{ name: "Pat Producer", roles: "Production" }],
  });
  // The original edition's artwork (not the deluxe one) was chosen.
  assert.ok(calls.includes("https://is1.mzstatic.com/a/1000x1000bb.jpg"));
  assert.ok(env.COVERS.objects.has(album.cover_key));
  assert.equal(env.COVERS.objects.get(album.cover_key).httpMetadata.contentType, "image/png");
  // A 250 px thumbnail from the same iTunes artwork, stored alongside.
  assert.ok(calls.includes("https://is1.mzstatic.com/a/250x250bb.jpg"));
  assert.match(album.thumb_key, /^covers\/[0-9a-f]{16}\.png$/);
  assert.notEqual(album.thumb_key, album.cover_key);
  assert.ok(env.COVERS.objects.has(album.thumb_key));

  const sub = await DB.prepare("SELECT status, imported_at FROM album_submissions WHERE id = 'sub1'").first();
  assert.equal(sub.status, "imported");
  const item = await DB.prepare("SELECT album_slug, submission_id FROM list_items WHERE list_id = 'l1'").first();
  assert.deepEqual(item, { album_slug: "test-album-test-artist", submission_id: null });
  assert.equal(indexNow[0][0], "https://www.bing.com/indexnow");
  assert.deepEqual(indexNow[0][1].urlList, ["https://bordawax.com/album/test-album-test-artist"]);

  // The new album is in the public catalogue straight away (this isolate's cache was dropped).
  const catalog = await (await worker.fetch(new Request("https://bordawax.com/api/catalog"), env)).json();
  assert.equal(catalog.albums["test-album-test-artist"].cover, `/media/${album.cover_key}`);
  assert.equal(catalog.albums["test-album-test-artist"].thumb, `/media/${album.thumb_key}`);
  const page = await (await worker.fetch(new Request("https://bordawax.com/album/test-album-test-artist"), env)).text();
  assert.match(page, /Second Song/);
  // A redelivered message for a finished job does nothing.
  assert.equal(await processImportJob(env, 1), "skipped");
});

test("a validation failure fails the job without retrying, and Retry queues a new one", async () => {
  const { env, DB, approve, call, sent } = await setup();
  await approve();
  mockFetch({ parse: () => new Response(JSON.stringify({ error: { code: "missingtitle" } })) });
  const acked = [];
  await worker.queue({ messages: [{ body: { jobId: 1 }, ack: () => acked.push("ack"), retry: () => acked.push("retry") }] }, env);
  assert.deepEqual(acked, ["ack"]);
  const row = await job(DB, 1);
  assert.equal(row.status, "failed");
  assert.match(row.error, /no track listing found on Wikipedia/);
  assert.equal((await DB.prepare("SELECT COUNT(*) AS n FROM albums WHERE slug = 'test-album-test-artist'").first()).n, 0);
  assert.equal((await DB.prepare("SELECT status FROM album_submissions WHERE id = 'sub1'").first()).status, "approved");

  const list = await (await call("GET", "/api/admin/imports")).json();
  assert.equal(list.submissions[0].job.status, "failed");
  const retry = await call("POST", "/api/admin/imports/sub1");
  assert.equal(retry.status, 202);
  assert.deepEqual((await retry.json()).job, { id: 2, status: "queued" });
  assert.deepEqual(sent.at(-1), { jobId: 2 });
});

test("transient errors are retried by the queue, then the job fails after the attempt limit", async () => {
  const { env, DB, approve } = await setup();
  await approve();
  mockFetch({ parse: () => new Response("upstream down", { status: 502 }) });
  const deliver = async () => {
    const acked = [];
    await worker.queue({ messages: [{ body: { jobId: 1 }, ack: () => acked.push("ack"), retry: (o) => acked.push(["retry", o]) }] }, env);
    return acked;
  };
  for (let attempt = 1; attempt < MAX_ATTEMPTS; attempt++) {
    assert.deepEqual(await deliver(), [["retry", { delaySeconds: 60 }]]);
    const row = await job(DB, 1);
    assert.equal(row.status, "queued");
    assert.equal(row.attempts, attempt);
    assert.match(row.error, new RegExp(`^Attempt ${attempt} failed \\(HTTP 502`));
  }
  assert.deepEqual(await deliver(), ["ack"]);
  const row = await job(DB, 1);
  assert.equal(row.status, "failed");
  assert.equal(row.attempts, MAX_ATTEMPTS);
  assert.match(row.error, /gave up after 3 attempts/);
});

test("imports refuse to run before the catalogue has been migrated into D1", async () => {
  const { env, DB, approve } = await setup();
  await approve();
  await DB.prepare("DELETE FROM albums").run();
  mockFetch();
  assert.equal(await processImportJob(env, 1), "failed");
  assert.match((await job(DB, 1)).error, /restore_catalog/);
});

test("an imported row's warnings come from the album as it is now, so fixes clear them", async () => {
  const { DB, call } = await setup();
  const now = Date.now();
  await DB.prepare("UPDATE album_submissions SET status = 'imported', album_slug = 'fixed-album', reviewed_at = ?, imported_at = ? WHERE id = 'sub1'").bind(now, now).run();
  await DB.prepare(
    "INSERT INTO import_jobs (submission_id, slug, status, attempts, warnings_json, created_at, updated_at) VALUES ('sub1', 'fixed-album', 'done', 1, ?, ?, ?)"
  )
    .bind(JSON.stringify(["cover is low resolution (300x300)", "no Apple Music match, so no previews", "missing writers on tracks [1]"]), now, now)
    .run();
  const tracks = JSON.stringify([{ number: 1, title: "A", writer: "Someone", duration: "3:00" }, { number: 2, title: "B", writer: "", duration: "4:00" }]);
  await DB.prepare(
    "INSERT INTO albums (slug, title, artist, year, genre, label, note, tracks_json, personnel_json, track_source, hidden, apple_id, cover_width, cover_height, created_at, updated_at) VALUES ('fixed-album', 'Fixed', 'Someone', 1990, 'Rock', 'L', '', ?, ?, 'wikipedia', 0, '123456', 1000, 1000, ?, ?)"
  )
    .bind(tracks, JSON.stringify({ musicians: [{ name: "X", roles: "vocals" }], production: [] }), now, now)
    .run();
  const list = await (await call("GET", "/api/admin/imports")).json();
  assert.deepEqual(list.submissions.find((x) => x.id === "sub1").job.warnings, ["missing writers on tracks [2]"]);
});
