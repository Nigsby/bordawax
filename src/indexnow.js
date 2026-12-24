/**
 * @fileoverview IndexNow: tells Bing (and other IndexNow search engines) about new
 * or changed pages so they're crawled within hours instead of waiting for the
 * sitemap. The key is public by design: search engines confirm ownership by
 * fetching https://bordawax.com/<key>.txt, a static file in the repo root.
 */

export const INDEXNOW_KEY = "1d6de466fc5876b0e6cc6c8efad89df8";
// Bing's endpoint: IndexNow engines share every submission with each other, and it
// verified this key straight away where the generic api.indexnow.org endpoint returned 403.
const ENDPOINT = "https://www.bing.com/indexnow";
const HOST = "bordawax.com";
const MAX_URLS = 10_000;

/**
 * Builds the IndexNow request body for a set of URLs on bordawax.com.
 * @param {string[]} urls absolute https://bordawax.com/... URLs
 * @returns {{ host: string, key: string, keyLocation: string, urlList: string[] }}
 */
export function indexNowPayload(urls) {
  const urlList = [...new Set(urls)].filter((u) => {
    try {
      const url = new URL(u);
      return url.protocol === "https:" && url.host === HOST;
    } catch (_) {
      return false;
    }
  });
  return { host: HOST, key: INDEXNOW_KEY, keyLocation: `https://${HOST}/${INDEXNOW_KEY}.txt`, urlList: urlList.slice(0, MAX_URLS) };
}

/**
 * Submits URLs to IndexNow. Never throws: indexing hints must not break the request
 * that triggered them. Returns the HTTP status (200/202 = accepted) or 0 on failure.
 * @param {string[]} urls
 * @returns {Promise<number>}
 */
export async function submitToIndexNow(urls) {
  const payload = indexNowPayload(urls);
  if (!payload.urlList.length) return 0;
  try {
    const res = await fetch(ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify(payload),
    });
    if (res.status !== 200 && res.status !== 202) console.warn(`IndexNow returned ${res.status} for ${payload.urlList.length} URLs`);
    return res.status;
  } catch (err) {
    console.warn("IndexNow submission failed:", err?.message);
    return 0;
  }
}
