/**
 * @fileoverview Disk cache for the importer's Wikipedia requests, shared by
 * scripts/importer_parity.mjs and scripts/fix_album_data.mjs. Every HTTP response is
 * cached in $TMPDIR/bordawax-wiki-cache (keyed by URL) so re-runs don't hit
 * Wikipedia; only uncached requests are polite-delayed.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { io } from "../src/importer/wikipedia.js";

export const CACHE = path.join(os.tmpdir(), "bordawax-wiki-cache");

const RETRIES = 6;

/** Seconds (or HTTP date) from a Retry-After header, as ms; null if absent or unparseable. */
export function retryAfterMs(value, now = Date.now()) {
  if (!value) return null;
  if (/^\d+$/.test(value.trim())) return Number(value) * 1000;
  const at = Date.parse(value);
  return Number.isNaN(at) ? null : Math.max(0, at - now);
}

/**
 * Retries network errors, 429 and 5xx with exponential backoff (2 s, 4 s, … capped at
 * 60 s), honouring Retry-After. Wikipedia throttles long runs of uncached requests.
 */
export async function fetchWithRetry(realFetch, url, init, { retries = RETRIES, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  for (let attempt = 0; ; attempt++) {
    let res = null;
    let error = null;
    try {
      res = await realFetch(url, init);
      if (res.status !== 429 && res.status < 500) return res;
    } catch (err) {
      error = err;
    }
    if (attempt >= retries) {
      if (error) throw error;
      return res;
    }
    const wait = retryAfterMs(res?.headers.get("Retry-After")) ?? Math.min(60_000, 2000 * 2 ** attempt);
    console.error(`  retrying ${String(url).slice(0, 80)} in ${Math.round(wait / 1000)} s (${error ? "network error" : `HTTP ${res.status}`})`);
    await sleep(wait);
  }
}

/** Routes the importer's io.fetch / io.sleep through the disk cache. */
export function installWikiCache() {
  fs.mkdirSync(CACHE, { recursive: true });
  const realFetch = globalThis.fetch;
  let lastWasCached = false;
  io.fetch = async (url, init) => {
    const file = path.join(CACHE, `${createHash("sha256").update(String(url)).digest("hex").slice(0, 32)}.json`);
    if (fs.existsSync(file)) {
      lastWasCached = true;
      const { status, body, base64 } = JSON.parse(fs.readFileSync(file, "utf8"));
      return new Response(base64 ? Buffer.from(base64, "base64") : body, { status });
    }
    lastWasCached = false;
    const res = await fetchWithRetry(realFetch, url, init);
    // Images (covers) are kept as bytes: reading them as text would corrupt them.
    const type = res.headers.get("Content-Type") || "";
    if (/^(?:image|application\/octet-stream)/.test(type)) {
      const data = Buffer.from(await res.arrayBuffer());
      if (res.ok) fs.writeFileSync(file, JSON.stringify({ url: String(url), status: res.status, base64: data.toString("base64") }));
      return new Response(data, { status: res.status });
    }
    const body = await res.text();
    if (res.ok) fs.writeFileSync(file, JSON.stringify({ url: String(url), status: res.status, body }));
    return new Response(body, { status: res.status });
  };
  const realSleep = io.sleep;
  io.sleep = (ms) => (lastWasCached && ms <= 1000 ? Promise.resolve() : realSleep(ms));
}
