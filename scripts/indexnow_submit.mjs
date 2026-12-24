#!/usr/bin/env node
/**
 * Submits every URL in the live sitemap to IndexNow (Bing, Yandex, Seznam and others).
 * Run after a deploy that adds or changes many pages:
 *   node scripts/indexnow_submit.mjs            # submit everything in https://bordawax.com/sitemap.xml
 *   node scripts/indexnow_submit.mjs --dry-run  # list what would be submitted
 * New albums are submitted automatically when they're marked imported.
 */
import { INDEXNOW_KEY, indexNowPayload, submitToIndexNow } from "../src/indexnow.js";

const dryRun = process.argv.includes("--dry-run");
const keyUrl = `https://bordawax.com/${INDEXNOW_KEY}.txt`;
const keyRes = await fetch(keyUrl);
const keyBody = keyRes.ok ? (await keyRes.text()).trim() : "";
if (keyBody !== INDEXNOW_KEY) {
  console.error(`The key file isn't live yet (${keyUrl} -> ${keyRes.status}). Deploy first.`);
  process.exit(1);
}
const xml = await (await fetch("https://bordawax.com/sitemap.xml")).text();
const urls = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].replace(/&amp;/g, "&"));
const { urlList } = indexNowPayload(urls);
console.log(`${urlList.length} URLs from the sitemap${dryRun ? " (dry run, nothing sent)" : ""}`);
if (dryRun) {
  console.log(urlList.slice(0, 5).join("\n") + (urlList.length > 5 ? `\n… and ${urlList.length - 5} more` : ""));
  process.exit(0);
}
const status = await submitToIndexNow(urlList);
const meaning = { 200: "accepted", 202: "accepted (key being verified)", 400: "bad request", 403: "key not valid for this site", 422: "URLs don't match the host or key", 429: "too many requests, try later" };
console.log(`IndexNow responded ${status}: ${meaning[status] || "unexpected"}`);
process.exit(status === 200 || status === 202 ? 0 : 1);
