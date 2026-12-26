import assert from "node:assert/strict";
import test from "node:test";
import { fetchWithRetry, retryAfterMs } from "../scripts/wiki_cache.mjs";

test("retryAfterMs reads seconds and HTTP dates", () => {
  assert.equal(retryAfterMs("5"), 5000);
  assert.equal(retryAfterMs(new Date(10_000).toUTCString(), 4000), 6000);
  assert.equal(retryAfterMs(null), null);
});

test("fetchWithRetry backs off on network errors and 429, honouring Retry-After", async () => {
  const waits = [];
  const replies = [
    () => { throw new TypeError("fetch failed"); },
    () => new Response("", { status: 429, headers: { "Retry-After": "7" } }),
    () => new Response("ok", { status: 200 }),
  ];
  const res = await fetchWithRetry(async () => replies.shift()(), "u", {}, { sleep: async (ms) => waits.push(ms) });
  assert.equal(await res.text(), "ok");
  assert.deepEqual(waits, [2000, 7000]);
});

test("fetchWithRetry gives up after the retry limit and returns 404s straight away", async () => {
  await assert.rejects(fetchWithRetry(async () => { throw new TypeError("fetch failed"); }, "u", {}, { retries: 2, sleep: async () => {} }), /fetch failed/);
  let calls = 0;
  const res = await fetchWithRetry(async () => (calls++, new Response("", { status: 404 })), "u", {}, { sleep: async () => {} });
  assert.equal(res.status, 404);
  assert.equal(calls, 1);
});
