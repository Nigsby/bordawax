import { test } from "node:test";
import assert from "node:assert/strict";
import { safeRedirect } from "../src/auth.js";
import { isSameOrigin, safeEqual, slugify } from "../src/http.js";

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
});
