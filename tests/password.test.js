import { test } from "node:test";
import assert from "node:assert/strict";
import { PBKDF2_ITERATIONS, checkPasswordRules, hashPassword, needsRehash, verifyPassword } from "../src/password.js";

const env = { PASSWORD_PEPPER: "test-pepper-0123456789abcdef" };

test("hashPassword round-trips and rejects a wrong password", async () => {
  const hash = await hashPassword(env, "correct horse battery");
  assert.match(hash, /^pbkdf2-sha256\$100000\$[A-Za-z0-9_-]+\$[A-Za-z0-9_-]+$/);
  assert.equal(await verifyPassword(env, "correct horse battery", hash), true);
  assert.equal(await verifyPassword(env, "correct horse batterY", hash), false);
});

test("each hash uses a fresh salt", async () => {
  assert.notEqual(await hashPassword(env, "same password 1"), await hashPassword(env, "same password 1"));
});

test("verifyPassword rejects tampered, malformed and missing hashes", async () => {
  const hash = await hashPassword(env, "correct horse battery");
  const parts = hash.split("$");
  const flipped = parts[3][0] === "A" ? "B" : "A";
  assert.equal(await verifyPassword(env, "correct horse battery", [...parts.slice(0, 3), flipped + parts[3].slice(1)].join("$")), false);
  assert.equal(await verifyPassword(env, "correct horse battery", hash.replace("$100000$", "$99999$")), false);
  assert.equal(await verifyPassword(env, "correct horse battery", hash.replace("$100000$", "$1000000$")), false);
  assert.equal(await verifyPassword(env, "correct horse battery", "garbage"), false);
  assert.equal(await verifyPassword(env, "correct horse battery", null), false);
});

test("the pepper is part of the hash", async () => {
  const hash = await hashPassword(env, "correct horse battery");
  assert.equal(await verifyPassword({ PASSWORD_PEPPER: "another-pepper" }, "correct horse battery", hash), false);
});

test("a missing pepper is a 503, not a weaker hash", async () => {
  await assert.rejects(hashPassword({}, "correct horse battery"), (err) => err.status === 503);
  await assert.rejects(verifyPassword({}, "x", "y"), (err) => err.status === 503);
});

test("checkPasswordRules enforces length and not-the-email", () => {
  assert.match(checkPasswordRules("short", "a@b.co"), /at least 10/);
  assert.match(checkPasswordRules("x".repeat(201), "a@b.co"), /at most 200/);
  assert.match(checkPasswordRules(" Long@Example.com ", "long@example.com"), /email/);
  assert.match(checkPasswordRules(undefined), /at least/);
  assert.equal(checkPasswordRules("a perfectly fine passphrase", "a@b.co"), null);
});

test("iterations never exceed the Workers PBKDF2 cap", async () => {
  assert.ok(PBKDF2_ITERATIONS <= 100_000);
  const hash = await hashPassword(env, "correct horse battery");
  assert.ok(Number(hash.split("$")[1]) <= 100_000);
  assert.equal(needsRehash(hash), false);
  assert.equal(needsRehash(hash.replace("$100000$", "$50000$")), true);
  assert.equal(needsRehash("bcrypt$x"), true);
});
