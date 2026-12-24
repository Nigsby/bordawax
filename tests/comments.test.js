import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AUTO_HIDE_REPORTS,
  MAX_BODY_LENGTH,
  canDeleteOwn,
  canPost,
  canReport,
  isAutoHidden,
  isPubliclyVisible,
  normaliseBody,
  validateBody,
} from "../src/comments.js";

const alice = { id: "u1", comments_blocked: 0 };
const bob = { id: "u2", comments_blocked: 0 };
const comment = (overrides = {}) => ({ user_id: "u1", deleted_at: null, report_count: 0, reviewed_at: null, ...overrides });

test("bodies are trimmed and line endings unified", () => {
  assert.equal(normaliseBody("  hello\r\nworld  \r\n"), "hello\nworld");
  assert.equal(normaliseBody("a  \nb"), "a\nb");
});

test("more than two consecutive blank lines collapse to two", () => {
  assert.equal(normaliseBody("a\n\n\n\n\n\nb"), "a\n\n\nb");
  assert.equal(normaliseBody("a\n\nb"), "a\n\nb");
  assert.equal(normaliseBody("a\n \n\t\n  \n\nb"), "a\n\n\nb");
});

test("control characters are stripped, HTML is kept as literal text", () => {
  assert.equal(normaliseBody("hi\u0000\u0007 there"), "hi there");
  assert.equal(normaliseBody("<b>hi</b>"), "<b>hi</b>");
});

test("empty, whitespace-only and non-string bodies are rejected", () => {
  for (const value of ["", "   ", "\n\n\t", null, undefined, 42, { body: "x" }]) {
    assert.equal(validateBody(value).ok, false, JSON.stringify(value));
  }
});

test("bodies are limited to 1000 characters after normalising", () => {
  assert.equal(validateBody("x".repeat(MAX_BODY_LENGTH)).ok, true);
  assert.equal(validateBody("x".repeat(MAX_BODY_LENGTH + 1)).ok, false);
  // Surrounding whitespace doesn't count.
  assert.equal(validateBody(`  ${"x".repeat(MAX_BODY_LENGTH)}  \n`).ok, true);
  // Emoji count as one character each.
  assert.equal(validateBody("🎵".repeat(MAX_BODY_LENGTH)).ok, true);
  assert.equal(validateBody("🎵".repeat(MAX_BODY_LENGTH + 1)).ok, false);
});

test("comments auto-hide at the report threshold until reviewed", () => {
  assert.equal(AUTO_HIDE_REPORTS, 3);
  assert.equal(isAutoHidden(comment({ report_count: 2 })), false);
  assert.equal(isAutoHidden(comment({ report_count: 3 })), true);
  assert.equal(isAutoHidden(comment({ report_count: 7 })), true);
  assert.equal(isAutoHidden(comment({ report_count: 7, reviewed_at: 123 })), false);
});

test("deleted and auto-hidden comments are not publicly visible", () => {
  assert.equal(isPubliclyVisible(comment()), true);
  assert.equal(isPubliclyVisible(comment({ deleted_at: 1 })), false);
  assert.equal(isPubliclyVisible(comment({ report_count: 3 })), false);
  assert.equal(isPubliclyVisible(comment({ report_count: 3, reviewed_at: 1 })), true);
});

test("posting requires a signed-in user who isn't blocked", () => {
  assert.equal(canPost(null), false);
  assert.equal(canPost(alice), true);
  assert.equal(canPost({ ...alice, comments_blocked: 1 }), false);
});

test("only the author can delete their own live comment", () => {
  assert.equal(canDeleteOwn(alice, comment()), true);
  assert.equal(canDeleteOwn(bob, comment()), false);
  assert.equal(canDeleteOwn(null, comment()), false);
  assert.equal(canDeleteOwn(alice, comment({ deleted_at: 1 })), false);
});

test("anyone signed in can report someone else's live comment", () => {
  assert.equal(canReport(bob, comment()), true);
  assert.equal(canReport(alice, comment()), false);
  assert.equal(canReport(null, comment()), false);
  assert.equal(canReport(bob, comment({ deleted_at: 1 })), false);
});
