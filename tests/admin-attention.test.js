import { test } from "node:test";
import assert from "node:assert/strict";
import { createD1, repoAssets, signIn } from "./helpers/d1.mjs";

// GET /api/admin/attention: the counts behind the admin badge.
const { default: worker } = await import("../src/worker.js");

async function setup() {
  const DB = createD1();
  const env = { DB, ASSETS: repoAssets };
  const admin = await signIn(DB);
  const fan = await signIn(DB, { id: "u2", handle: "fan", isAdmin: false });
  const get = (cookie) => worker.fetch(new Request("https://bordawax.com/api/admin/attention", { headers: { Cookie: cookie } }), env);
  return { DB, admin, fan, get };
}

test("counts pending suggestions and reported comments not yet reviewed", async () => {
  const { DB, admin, fan, get } = await setup();
  assert.equal((await get(fan)).status, 403);
  assert.deepEqual(await (await get(admin)).json(), { pendingSubmissions: 0, reportedComments: 0 });

  const now = Date.now();
  for (const [id, status] of [["s1", "pending"], ["s2", "pending"], ["s3", "approved"], ["s4", "rejected"]]) {
    await DB.prepare("INSERT INTO album_submissions (id, submitted_by, title, artist, status, created_at) VALUES (?, 'u2', ?, 'Band', ?, ?)").bind(id, `Album ${id}`, status, now).run();
  }
  const comment = (id, { reports = 0, deleted = null, reviewed = null } = {}) =>
    DB.prepare("INSERT INTO comments (id, album_slug, user_id, body, created_at, report_count, deleted_at, reviewed_at) VALUES (?, 'kid-a-radiohead', 'u2', 'Hi', ?, ?, ?, ?)")
      .bind(id, now - 10_000, reports, deleted, reviewed)
      .run();
  const report = (id, at) => DB.prepare("INSERT INTO comment_reports (comment_id, user_id, created_at) VALUES (?, 'admin1', ?)").bind(id, at).run();

  await comment("c-clean");
  await comment("c-new", { reports: 1 });
  await report("c-new", now - 5_000);
  await comment("c-hidden", { reports: 3 }); // auto-hidden, still waiting for an admin
  await report("c-hidden", now - 5_000);
  await comment("c-deleted", { reports: 2, deleted: now });
  await comment("c-restored", { reports: 1, reviewed: now - 1_000 });
  await report("c-restored", now - 5_000); // reported before the review: dealt with
  await comment("c-again", { reports: 2, reviewed: now - 8_000 });
  await report("c-again", now - 4_000); // reported again after the review

  const res = await get(admin);
  assert.equal(res.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(await res.json(), { pendingSubmissions: 2, reportedComments: 3 });
});
