import { test } from "node:test";
import assert from "node:assert/strict";
import { createD1, createR2, png, repoAssets, signIn } from "./helpers/d1.mjs";

// Admin → Albums: list, edit, re-cover, hide and delete catalogue albums (src/album-admin.js).
const { default: worker } = await import("../src/worker.js");
const { invalidateCatalog } = await import("../src/catalog-db.js");
const { io } = await import("../src/importer/wikipedia.js");

const RANKED = "abbey-road-the-beatles"; // on the source lists in data/lists.json
const TRACKS = JSON.stringify([{ number: 1, title: "Come Together", duration: "4:20", writer: "Lennon–McCartney", credit: "" }]);

/** JPEG header bytes (SOI + SOF0) for a size. */
function jpeg(width, height, pad = 1000) {
  const bytes = new Uint8Array(20 + pad);
  bytes.set([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 255, width >> 8, width & 255, 0x03]);
  return bytes;
}

async function setup() {
  invalidateCatalog();
  const DB = createD1();
  const env = { DB, COVERS: createR2(), ASSETS: repoAssets };
  const now = Date.now();
  const insert = (slug, title, artist, extra = {}) =>
    DB.prepare("INSERT INTO albums (slug, title, artist, year, genre, label, note, tracks_json, track_source, hidden, created_at, updated_at) VALUES (?, ?, ?, ?, 'Rock', 'Label', 'Note', ?, 'wikipedia', ?, ?, ?)")
      .bind(slug, title, artist, extra.year ?? 1990, TRACKS, extra.hidden ?? 0, now, now)
      .run();
  await insert(RANKED, "Abbey Road", "The Beatles", { year: 1969 });
  await insert("lonely-album-zed", "Lonely Album", "Zed");
  await insert("blue-thing-adam", "Blue Thing", "Adam");
  for (let i = 0; i < 55; i++) await insert(`filler-${i}`, `Filler ${String(i).padStart(2, "0")}`, "Mid Band");
  const admin = await signIn(DB);
  const fan = await signIn(DB, { id: "u2", handle: "fan", isAdmin: false });
  const call = (method, pathname, { body, raw, type, cookie = admin, origin = "https://bordawax.com" } = {}) =>
    worker.fetch(
      new Request(`https://bordawax.com${pathname}`, {
        method,
        headers: {
          Cookie: cookie,
          ...(origin ? { Origin: origin } : {}),
          ...(body ? { "Content-Type": "application/json" } : raw ? { "Content-Type": type } : {}),
        },
        body: body ? JSON.stringify(body) : raw,
      }),
      env
    );
  return { env, DB, call, fan };
}

/** Replaces global fetch (IndexNow) for the duration of fn. */
async function withFetch(fn) {
  const calls = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => (calls.push([String(url), init]), new Response(null, { status: 202 }));
  try {
    await fn();
  } finally {
    globalThis.fetch = real;
  }
  return calls;
}

test("album admin routes are admin-only and mutations same-origin", async () => {
  const { call, fan } = await setup();
  assert.equal((await call("GET", "/api/admin/albums", { cookie: fan })).status, 403);
  assert.equal((await call("GET", `/api/admin/albums/${RANKED}`, { cookie: "" })).status, 401);
  assert.equal((await call("PUT", `/api/admin/albums/${RANKED}`, { body: { title: "X" }, cookie: fan })).status, 403);
  assert.equal((await call("PUT", `/api/admin/albums/${RANKED}`, { body: { title: "X" }, origin: "https://evil.example" })).status, 403);
  assert.equal((await call("POST", `/api/admin/albums/lonely-album-zed/hide`, { origin: null })).status, 403);
  assert.equal((await call("DELETE", `/api/admin/albums/lonely-album-zed`, { origin: "https://evil.example" })).status, 403);
});

test("list: search, sorting by artist then title, pagination, hidden included", async () => {
  const { call, DB } = await setup();
  await DB.prepare("UPDATE albums SET hidden = 1 WHERE slug = 'lonely-album-zed'").run();
  const page1 = await (await call("GET", "/api/admin/albums")).json();
  assert.equal(page1.total, 58);
  assert.equal(page1.albums.length, 50);
  assert.equal(page1.albums[0].slug, "blue-thing-adam");
  assert.equal(page1.albums[1].slug, "filler-0");
  const page2 = await (await call("GET", "/api/admin/albums?offset=50")).json();
  assert.equal(page2.albums.length, 8);
  assert.equal(page2.albums.at(-1).slug, "lonely-album-zed");
  assert.equal(page2.albums.at(-1).hidden, true);
  const found = await (await call("GET", "/api/admin/albums?q=BLUE")).json();
  assert.deepEqual(found.albums.map((a) => a.slug), ["blue-thing-adam"]);
  const beatles = await (await call("GET", "/api/admin/albums?q=beatles")).json();
  assert.equal(beatles.albums[0].inSourceLists, true);
  assert.equal(beatles.albums[0].track_source, "wikipedia");
  assert.equal((await (await call("GET", "/api/admin/albums?q=100%25")).json()).total, 0);
});

test("get returns the full album with usage and recent edits", async () => {
  const { call, DB } = await setup();
  const now = Date.now();
  await DB.prepare("INSERT INTO lists (id, user_id, title, slug, created_at, updated_at) VALUES ('l1', 'u2', 'Mine', 'mine', ?, ?)").bind(now, now).run();
  await DB.prepare("INSERT INTO list_items (list_id, position, album_slug) VALUES ('l1', 1, ?)").bind(RANKED).run();
  await DB.prepare("INSERT INTO comments (id, album_slug, user_id, body, created_at) VALUES ('c1', ?, 'u2', 'Great', ?)").bind(RANKED, now).run();
  await withFetch(() => call("PUT", `/api/admin/albums/${RANKED}`, { body: { label: "Apple" } }));
  const data = await (await call("GET", `/api/admin/albums/${RANKED}`)).json();
  assert.equal(data.album.title, "Abbey Road");
  assert.equal(data.album.label, "Apple");
  assert.equal(data.album.tracks[0].title, "Come Together");
  assert.equal(data.album.personnel, null);
  assert.ok(data.usage.sourceLists.length >= 1);
  assert.equal(data.usage.userLists, 1);
  assert.equal(data.usage.comments, 1);
  assert.deepEqual(data.edits.map((e) => [e.action, e.admin]), [["update", "admin"]]);
  assert.equal((await call("GET", "/api/admin/albums/nope")).status, 404);
});

test("PUT saves an edit, renumbers tracks, writes an audit row, updates the catalogue and pings IndexNow", async () => {
  const { call, DB } = await setup();
  assert.equal((await (await call("GET", "/api/catalog")).json()).albums[RANKED].label, "Label");
  let res;
  const indexNow = await withFetch(async () => {
    res = await call("PUT", `/api/admin/albums/${RANKED}`, {
      body: {
        title: "  Abbey Road (Remaster) ",
        year: "1970",
        genre: "Pop",
        label: "Apple",
        note: "Edited.",
        track_source: "canonical",
        tracks: [
          { number: 7, title: "Something", duration: "3:03", writer: "Harrison", credit: "" },
          { number: 2, title: "Octopus's Garden", duration: "", writer: "", credit: "" },
        ],
        personnel: { musicians: [{ name: " Ringo ", roles: "Drums" }], production: [] },
      },
    });
  });
  assert.equal(res.status, 200);
  const row = await DB.prepare("SELECT * FROM albums WHERE slug = ?").bind(RANKED).first();
  assert.equal(row.title, "Abbey Road (Remaster)");
  assert.equal(row.year, 1970);
  assert.equal(row.genre, "Pop");
  assert.equal(row.track_source, "canonical");
  assert.deepEqual(JSON.parse(row.tracks_json).map((t) => [t.number, t.title]), [[1, "Something"], [2, "Octopus's Garden"]]);
  assert.deepEqual(JSON.parse(row.personnel_json), { musicians: [{ name: "Ringo", roles: "Drums" }], production: [] });
  const edit = await DB.prepare("SELECT * FROM album_edits WHERE slug = ?").bind(RANKED).first();
  assert.equal(edit.action, "update");
  assert.equal(edit.admin_id, "admin1");
  assert.equal(JSON.parse(edit.before_json).title, "Abbey Road");
  assert.equal(JSON.parse(edit.before_json).tracks_json, TRACKS);
  const catalog = await (await call("GET", "/api/catalog")).json();
  assert.equal(catalog.albums[RANKED].title, "Abbey Road (Remaster)");
  const details = await (await call("GET", `/api/albums/${RANKED}/details`)).json();
  assert.equal(details.tracks[0].title, "Something");
  assert.equal(indexNow.length, 1);
  assert.deepEqual(JSON.parse(indexNow[0][1].body).urlList, [`https://bordawax.com/album/${RANKED}`]);
  // The slug is immutable.
  const slugRes = await call("PUT", `/api/admin/albums/${RANKED}`, { body: { slug: "other" } });
  assert.equal(slugRes.status, 400);
  assert.ok((await slugRes.json()).errors.slug);
});

test("PUT rejects invalid fields with a field error map", async () => {
  const { call, DB } = await setup();
  const errorsFor = async (body) => {
    const res = await call("PUT", `/api/admin/albums/${RANKED}`, { body });
    assert.equal(res.status, 400);
    return (await res.json()).errors;
  };
  assert.ok((await errorsFor({ year: 1800 })).year);
  assert.ok((await errorsFor({ year: new Date().getUTCFullYear() + 2 })).year);
  assert.ok((await errorsFor({ genre: "Polka" })).genre);
  assert.ok((await errorsFor({ title: "   " })).title);
  assert.ok((await errorsFor({ note: "x".repeat(501) })).note);
  assert.ok((await errorsFor({ track_source: "guess" })).track_source);
  assert.ok((await errorsFor({ tracks: [{ title: "A", duration: "3m" }] }))["tracks.1.duration"]);
  assert.ok((await errorsFor({ tracks: [{ title: "" }] }))["tracks.1.title"]);
  assert.ok((await errorsFor({ tracks: [] })).tracks);
  assert.ok((await errorsFor({ tracks: Array.from({ length: 61 }, (_, i) => ({ title: `T${i}` })) })).tracks);
  assert.ok((await errorsFor({ personnel: { musicians: [{ roles: "Bass" }] } }))["personnel.musicians.1.name"]);
  const several = await errorsFor({ year: "abc", genre: "Nope", title: "" });
  assert.deepEqual(Object.keys(several).sort(), ["genre", "title", "year"]);
  // Nothing was written.
  assert.equal((await DB.prepare("SELECT COUNT(*) AS n FROM album_edits").first()).n, 0);
  assert.equal((await DB.prepare("SELECT title FROM albums WHERE slug = ?").bind(RANKED).first()).title, "Abbey Road");
});

test("cover upload: raw PNG stored with immutable metadata; small, non-image and oversized rejected", async () => {
  const { call, DB, env } = await setup();
  const res = await call("POST", `/api/admin/albums/${RANKED}/cover`, { raw: png(600, 600), type: "image/png" });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.match(body.cover, /^\/media\/covers\/[0-9a-f]{16}\.png$/);
  assert.equal(body.needsThumb, true);
  assert.equal(body.thumb, null);
  const row = await DB.prepare("SELECT * FROM albums WHERE slug = ?").bind(RANKED).first();
  assert.equal(row.cover_width, 600);
  assert.equal(row.cover_source, "Upload");
  assert.equal(row.thumb_key, null);
  const stored = env.COVERS.objects.get(row.cover_key);
  assert.equal(stored.httpMetadata.contentType, "image/png");
  assert.equal(stored.httpMetadata.cacheControl, "public, max-age=31536000, immutable");
  assert.equal((await DB.prepare("SELECT action FROM album_edits").first()).action, "cover");
  assert.equal((await (await call("GET", "/api/catalog")).json()).albums[RANKED].cover, body.cover);

  assert.equal((await call("POST", `/api/admin/albums/${RANKED}/cover`, { raw: png(299, 600), type: "image/png" })).status, 400);
  assert.equal((await call("POST", `/api/admin/albums/${RANKED}/cover`, { raw: new TextEncoder().encode("not an image at all"), type: "image/jpeg" })).status, 400);
  assert.equal((await call("POST", `/api/admin/albums/${RANKED}/cover`, { raw: png(600, 600, 8 * 1024 * 1024), type: "image/png" })).status, 413);
  assert.equal((await call("POST", `/api/admin/albums/${RANKED}/cover`, { raw: png(600, 600), type: "image/gif" })).status, 415);
});

test("cover from a URL: https only, iTunes thumbnail fetched, other URLs need a browser thumbnail", async () => {
  const { call, DB, env } = await setup();
  const fetched = [];
  io.fetch = async (url, init) => {
    fetched.push([String(url), init?.headers?.["User-Agent"]]);
    if (String(url).includes("250x250bb")) return new Response(jpeg(250, 250));
    if (String(url).includes("missing")) return new Response("nope", { status: 404 });
    return new Response(jpeg(1000, 1000));
  };
  assert.equal((await call("POST", `/api/admin/albums/${RANKED}/cover`, { body: { url: "http://example.com/a.jpg" } })).status, 400);
  assert.equal((await call("POST", `/api/admin/albums/${RANKED}/cover`, { body: { url: "https://example.com/missing.jpg" } })).status, 502);

  const itunes = "https://is1.mzstatic.com/image/thumb/x/1000x1000bb.jpg";
  const body = await (await call("POST", `/api/admin/albums/${RANKED}/cover`, { body: { url: itunes } })).json();
  assert.equal(body.needsThumb, false);
  assert.match(body.thumb, /^\/media\/covers\/[0-9a-f]{16}\.jpg$/);
  assert.ok(fetched.some(([u]) => u === itunes.replace("1000x1000bb", "250x250bb")));
  assert.ok(fetched.every(([, ua]) => ua?.startsWith("bordawax-import")));
  const row = await DB.prepare("SELECT * FROM albums WHERE slug = ?").bind(RANKED).first();
  assert.equal(row.cover_source, itunes);
  assert.equal(row.cover_width, 1000);
  assert.ok(env.COVERS.objects.has(row.thumb_key));
  assert.notEqual(row.thumb_key, row.cover_key);

  const other = await (await call("POST", `/api/admin/albums/${RANKED}/cover`, { body: { url: "https://example.com/cover.jpg" } })).json();
  assert.equal(other.needsThumb, true);
  assert.equal((await DB.prepare("SELECT thumb_key FROM albums WHERE slug = ?").bind(RANKED).first()).thumb_key, null);
});

test("thumb endpoint stores a small JPEG and rejects others", async () => {
  const { call, DB } = await setup();
  const res = await call("POST", `/api/admin/albums/${RANKED}/thumb`, { raw: jpeg(250, 250), type: "image/jpeg" });
  assert.equal(res.status, 200);
  const { thumb } = await res.json();
  assert.equal((await DB.prepare("SELECT thumb_key FROM albums WHERE slug = ?").bind(RANKED).first()).thumb_key, thumb.replace("/media/", ""));
  assert.equal((await (await call("GET", "/api/catalog")).json()).albums[RANKED].thumb, thumb);
  assert.equal((await call("POST", `/api/admin/albums/${RANKED}/thumb`, { raw: jpeg(500, 500), type: "image/jpeg" })).status, 400);
  assert.equal((await call("POST", `/api/admin/albums/${RANKED}/thumb`, { raw: png(250, 250), type: "image/png" })).status, 415);
  assert.equal((await call("POST", `/api/admin/albums/${RANKED}/thumb`, { raw: jpeg(250, 250, 400 * 1024), type: "image/jpeg" })).status, 413);
});

test("hide is refused for source-list albums; hidden albums leave the catalogue and album pages", async () => {
  const { call, DB } = await setup();
  const refused = await call("POST", `/api/admin/albums/${RANKED}/hide`);
  assert.equal(refused.status, 409);
  assert.match((await refused.json()).error, /rankings/);
  assert.equal((await call("GET", "/album/lonely-album-zed")).status, 200);
  assert.equal((await call("POST", "/api/admin/albums/lonely-album-zed/hide")).status, 200);
  assert.equal((await DB.prepare("SELECT hidden FROM albums WHERE slug = 'lonely-album-zed'").first()).hidden, 1);
  assert.equal((await (await call("GET", "/api/catalog")).json()).albums["lonely-album-zed"], undefined);
  assert.equal((await call("GET", "/album/lonely-album-zed")).status, 404);
  assert.equal((await call("GET", "/api/albums/lonely-album-zed/details")).status, 404);
  assert.equal((await call("POST", "/api/admin/albums/lonely-album-zed/unhide")).status, 200);
  assert.ok((await (await call("GET", "/api/catalog")).json()).albums["lonely-album-zed"]);
  const actions = (await DB.prepare("SELECT action FROM album_edits ORDER BY id").all()).results.map((r) => r.action);
  assert.deepEqual(actions, ["hide", "unhide"]);
});

test("delete is refused while referenced, allowed otherwise, and keeps the row in the audit log", async () => {
  const { call, DB } = await setup();
  const now = Date.now();
  const refusedFor = async (slug, pattern) => {
    const res = await call("DELETE", `/api/admin/albums/${slug}`);
    assert.equal(res.status, 409);
    assert.match((await res.json()).error, pattern);
  };
  await refusedFor(RANKED, /ranked.*Hide it instead/);

  await DB.prepare("INSERT INTO lists (id, user_id, title, slug, created_at, updated_at) VALUES ('l1', 'u2', 'Mine', 'mine', ?, ?)").bind(now, now).run();
  await DB.prepare("INSERT INTO list_items (list_id, position, album_slug) VALUES ('l1', 1, 'lonely-album-zed')").run();
  await refusedFor("lonely-album-zed", /user list/);
  await DB.prepare("DELETE FROM list_items").run();

  await DB.prepare("INSERT INTO comments (id, album_slug, user_id, body, created_at) VALUES ('c1', 'lonely-album-zed', 'u2', 'Hi', ?)").bind(now).run();
  await refusedFor("lonely-album-zed", /comment/);
  await DB.prepare("DELETE FROM comments").run();

  assert.equal((await call("DELETE", "/api/admin/albums/lonely-album-zed")).status, 200);
  assert.equal(await DB.prepare("SELECT slug FROM albums WHERE slug = 'lonely-album-zed'").first(), null);
  const edit = await DB.prepare("SELECT * FROM album_edits WHERE action = 'delete'").first();
  assert.equal(JSON.parse(edit.before_json).title, "Lonely Album");
  assert.equal((await (await call("GET", "/api/catalog")).json()).albums["lonely-album-zed"], undefined);
  assert.equal((await call("GET", "/api/admin/albums/lonely-album-zed")).status, 404);
});

test("validateAlbumEdit checks and clears apple_id", async () => {
  const { validateAlbumEdit } = await import("../src/album-admin.js");
  assert.deepEqual(validateAlbumEdit({ apple_id: " 1441164426 " }).changes, { apple_id: "1441164426" });
  assert.deepEqual(validateAlbumEdit({ apple_id: "" }).changes, { apple_id: null });
  assert.deepEqual(validateAlbumEdit({ apple_id: null }).changes, { apple_id: null });
  assert.ok(validateAlbumEdit({ apple_id: "https://music.apple.com/album/1" }).errors.apple_id);
});
