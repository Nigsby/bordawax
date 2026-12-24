import { test } from "node:test";
import assert from "node:assert/strict";
import { decideIdentity, normalizeEmail } from "../src/auth.js";
import { authKeys, rateLimit } from "../src/ratelimit.js";

const none = { identityUserId: null, linkUserId: null, email: null, emailVerified: false, verifiedOwnerId: null, anyOwnerId: null };

test("a known identity signs in to its own account", () => {
  assert.deepEqual(decideIdentity({ ...none, identityUserId: "u1", email: "a@b.co", emailVerified: true, verifiedOwnerId: "u2" }), {
    action: "login",
    userId: "u1",
  });
});

test("a verified email links to the account that owns it (Google/GitHub)", () => {
  assert.deepEqual(decideIdentity({ ...none, email: "a@b.co", emailVerified: true, verifiedOwnerId: "u1", anyOwnerId: "u1" }), {
    action: "link",
    userId: "u1",
  });
});

test("an unverified (Facebook) email matching any account is refused", () => {
  assert.deepEqual(decideIdentity({ ...none, email: "a@b.co", emailVerified: false, verifiedOwnerId: "u1", anyOwnerId: "u1" }), {
    action: "refuse",
    code: "email-exists",
  });
  assert.equal(decideIdentity({ ...none, email: "a@b.co", emailVerified: false, anyOwnerId: "u9" }).action, "refuse");
});

test("new identities with no matching email create an account", () => {
  assert.deepEqual(decideIdentity({ ...none, email: "new@b.co", emailVerified: false }), { action: "create" });
  assert.deepEqual(decideIdentity({ ...none, email: "new@b.co", emailVerified: true }), { action: "create" });
  assert.deepEqual(decideIdentity(none), { action: "create" });
});

test("connecting while signed in attaches to the signed-in user, even with an unverified email", () => {
  assert.deepEqual(decideIdentity({ ...none, linkUserId: "me", email: "x@b.co", emailVerified: false, anyOwnerId: "other" }), {
    action: "link",
    userId: "me",
  });
  assert.deepEqual(decideIdentity({ ...none, linkUserId: "me", identityUserId: "me" }), { action: "login", userId: "me" });
});

test("connecting an identity owned by another account is refused", () => {
  assert.deepEqual(decideIdentity({ ...none, linkUserId: "me", identityUserId: "other" }), { action: "refuse", code: "identity-taken" });
});

test("normalizeEmail lower-cases, trims and rejects junk", () => {
  assert.equal(normalizeEmail("  Ada@Example.COM "), "ada@example.com");
  assert.equal(normalizeEmail("not-an-email"), null);
  assert.equal(normalizeEmail(`${"a".repeat(250)}@b.co`), null);
  assert.equal(normalizeEmail(42), null);
});

test("rateLimit allows without a binding and throws 429 when a key is over", async () => {
  await rateLimit({}, ["k"]);
  const seen = [];
  const env = { AUTH_LIMITER: { limit: async ({ key }) => (seen.push(key), { success: !key.includes("email") }) } };
  await assert.rejects(rateLimit(env, ["login:ip:1", "login:email:a@b.co"]), (err) => err.status === 429);
  assert.deepEqual(seen, ["login:ip:1", "login:email:a@b.co"]);
  // A failing binding degrades to "allowed".
  await rateLimit({ AUTH_LIMITER: { limit: async () => { throw new Error("down"); } } }, ["k"]);
});

test("authKeys keys by IP and optionally by email", () => {
  const req = new Request("https://bordawax.com/api/auth/login", { headers: { "CF-Connecting-IP": "203.0.113.5" } });
  assert.deepEqual(authKeys("login", req, "a@b.co"), ["login:ip:203.0.113.5", "login:email:a@b.co"]);
  assert.deepEqual(authKeys("login", new Request("http://localhost/"), null), ["login:ip:local"]);
});
