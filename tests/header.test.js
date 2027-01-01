import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

// The site header is the same on every page: index.html has its own copy (filled in by
// js/account.js), every server-rendered page gets siteHeader() (filled in by js/header.js).
const { HEADER_ICONS, siteHeader } = await import("../src/pages/html.js");
const { default: worker } = await import("../src/worker.js");
const { createD1, repoAssets } = await import("./helpers/d1.mjs");
const home = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
const homeHeader = home.slice(home.indexOf("<header"), home.indexOf("</header>"));

const labels = (html) => [...html.matchAll(/<span class="text-xs font-semibold max-\[400px\]:sr-only">([^<]+)<\/span>/g)].map((m) => m[1]);
const ariaLabels = (html) => [...html.matchAll(/aria-label="([^"]+)"/g)].map((m) => m[1]);

test("the homepage and every other page share the same header links, icons and controls", () => {
  const server = siteHeader();
  assert.deepEqual(labels(homeHeader), ["Top 100", "Quiz", "Blog"]);
  assert.deepEqual(labels(server), ["Top 100", "Quiz", "Blog"]);
  for (const key of ["top100", "quiz", "blog", "search", "lists", "info"]) {
    assert.ok(homeHeader.includes(HEADER_ICONS[key]), `homepage header has the ${key} icon`);
    assert.ok(server.includes(HEADER_ICONS[key]), `page header has the ${key} icon`);
  }
  assert.deepEqual(ariaLabels(server), ariaLabels(homeHeader));
  for (const id of ['id="myListsCount"', 'id="accountArea"', 'id="myListsBtn"']) {
    assert.ok(homeHeader.includes(id) && server.includes(id), id);
  }
  assert.ok(server.includes('<script type="module" src="/js/header.js"></script>'));
});

test("each page marks its own section in the header", async () => {
  const env = { DB: createD1(), ASSETS: repoAssets };
  const current = async (path) => {
    const html = await (await worker.fetch(new Request(`https://bordawax.com${path}`), env)).text();
    return [...html.matchAll(/<a href="([^"]+)" class="header-pill is-current" aria-current="page">/g)].map((m) => m[1]);
  };
  assert.deepEqual(await current("/quiz"), ["/quiz"]);
  assert.deepEqual(await current("/blog"), ["/blog"]);
  assert.deepEqual(await current("/best"), ["/"]);
  assert.match(homeHeader, /<a href="\/" data-jump="albums" class="header-pill is-current" aria-current="page">/);
});
