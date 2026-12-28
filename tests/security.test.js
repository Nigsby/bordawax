import { test } from "node:test";
import assert from "node:assert/strict";
import { safeRedirect } from "../src/auth.js";
import { autoCapitalize, isSameOrigin, safeEqual, slugify } from "../src/http.js";

test("safeRedirect only allows same-site paths", () => {
  assert.equal(safeRedirect("/my-lists"), "/my-lists");
  assert.equal(safeRedirect("//evil.example"), "/");
  assert.equal(safeRedirect("https://evil.example"), "/");
  assert.equal(safeRedirect("/\\evil.example"), "/");
  assert.equal(safeRedirect(undefined), "/");
});

test("isSameOrigin checks Origin, then Referer, and rejects neither", () => {
  const site = "https://bordawax.com";
  const req = (headers) => new Request(`${site}/api/lists`, { method: "POST", headers });
  assert.equal(isSameOrigin(req({ Origin: site }), site), true);
  assert.equal(isSameOrigin(req({ Origin: "https://evil.example" }), site), false);
  assert.equal(isSameOrigin(req({ Referer: `${site}/` }), site), true);
  assert.equal(isSameOrigin(req({ Referer: "https://evil.example/x" }), site), false);
  assert.equal(isSameOrigin(req({}), site), false);
});

test("safeEqual compares tokens exactly", () => {
  assert.equal(safeEqual("abc", "abc"), true);
  assert.equal(safeEqual("abc", "abd"), false);
  assert.equal(safeEqual("abc", "abcd"), false);
  assert.equal(safeEqual(undefined, "abc"), false);
});

test("slugify matches the albums.json convention", () => {
  assert.equal(slugify("What's Going On Marvin Gaye"), "whats-going-on-marvin-gaye");
  assert.equal(slugify("Homogenic Björk"), "homogenic-bjork");
  assert.equal(slugify("Beyoncé Beyoncé"), "beyonce-beyonce");
  assert.equal(slugify("Ágætis byrjun Sigur Rós"), "agaetis-byrjun-sigur-ros");
  assert.equal(slugify("Straße Øresund"), "strasse-oresund");
});

test("autoCapitalize title-cases all-lowercase input and leaves styled text alone", () => {
  assert.equal(autoCapitalize("the boatman's call"), "The Boatman's Call");
  assert.equal(autoCapitalize("nick cave & the bad seeds"), "Nick Cave & the Bad Seeds");
  assert.equal(autoCapitalize("songs in the key of life"), "Songs in the Key of Life");
  assert.equal(autoCapitalize("prince and the revolution"), "Prince and the Revolution");
  assert.equal(autoCapitalize("what's going on"), "What's Going On");
  assert.equal(autoCapitalize("led zeppelin iv"), "Led Zeppelin IV");
  assert.equal(autoCapitalize("(there'll be) peace in the valley"), "(There'll Be) Peace in the Valley");
  assert.equal(autoCapitalize("all things must pass: deluxe"), "All Things Must Pass: Deluxe");
  assert.equal(autoCapitalize("self-titled"), "Self-Titled");
  assert.equal(autoCapitalize("1989"), "1989");
  assert.equal(autoCapitalize("björk"), "Björk");
  assert.equal(autoCapitalize("the stone roses"), "The Stone Roses");
  // Anything with a capital letter is deliberate and kept as typed.
  assert.equal(autoCapitalize("MF DOOM"), "MF DOOM");
  assert.equal(autoCapitalize("dEUS"), "dEUS");
  assert.equal(autoCapitalize("good kid, m.A.A.d city"), "good kid, m.A.A.d city");
});

test("IndexNow payload only includes https bordawax.com URLs, deduplicated", async () => {
  const { indexNowPayload, INDEXNOW_KEY } = await import("../src/indexnow.js");
  const p = indexNowPayload([
    "https://bordawax.com/album/x",
    "https://bordawax.com/album/x",
    "http://bordawax.com/album/y",
    "https://evil.example/album/z",
    "not a url",
  ]);
  assert.deepEqual(p.urlList, ["https://bordawax.com/album/x"]);
  assert.equal(p.host, "bordawax.com");
  assert.equal(p.keyLocation, `https://bordawax.com/${INDEXNOW_KEY}.txt`);
});

test("security.txt names the contact and an Expires date under a year ahead", async () => {
  const { default: worker } = await import("../src/worker.js");
  const res = await worker.fetch(new Request("https://bordawax.com/.well-known/security.txt"), {});
  assert.equal(res.status, 200);
  assert.match(res.headers.get("Content-Type"), /^text\/plain/);
  const body = await res.text();
  assert.match(body, /^Contact: mailto:security@bordawax\.com$/m);
  const expires = Date.parse(body.match(/^Expires: (.+)$/m)[1]);
  const days = (expires - Date.now()) / 86_400_000;
  assert.ok(days > 150 && days < 365, `${days} days`);
});
