/**
 * @fileoverview Password hashing for email/password accounts.
 *
 * Format: `pbkdf2-sha256$<iterations>$<salt b64url>$<hash b64url>`, computed as
 * PBKDF2-SHA256 over HMAC-SHA256(PASSWORD_PEPPER, password). The pepper is a
 * Worker secret, so a leaked database alone is not enough to brute-force
 * hashes. Workers cap PBKDF2 at 100,000 iterations; never exceed it.
 */

import { HttpError, base64Url, safeEqual } from "./http.js";

export const PBKDF2_ITERATIONS = 100_000;
export const MIN_PASSWORD_LENGTH = 10;
export const MAX_PASSWORD_LENGTH = 200;
const SALT_BYTES = 16;
const HASH_BITS = 256;
const SCHEME = "pbkdf2-sha256";

const encoder = new TextEncoder();

/**
 * Returns an error message if the password breaks the rules, otherwise null.
 * @param {unknown} password
 * @param {string} [email]
 * @returns {string | null}
 */
export function checkPasswordRules(password, email = "") {
  if (typeof password !== "string" || password.length < MIN_PASSWORD_LENGTH) {
    return `Password must be at least ${MIN_PASSWORD_LENGTH} characters`;
  }
  if (password.length > MAX_PASSWORD_LENGTH) return `Password must be at most ${MAX_PASSWORD_LENGTH} characters`;
  if (email && password.trim().toLowerCase() === String(email).trim().toLowerCase()) {
    return "Password must not be your email address";
  }
  return null;
}

function pepperOf(env) {
  if (!env?.PASSWORD_PEPPER) throw new HttpError(503, "Password sign-in is not configured");
  return env.PASSWORD_PEPPER;
}

async function derive(pepper, password, salt, iterations) {
  const hmacKey = await crypto.subtle.importKey("raw", encoder.encode(pepper), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const peppered = await crypto.subtle.sign("HMAC", hmacKey, encoder.encode(password));
  const baseKey = await crypto.subtle.importKey("raw", peppered, "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, baseKey, HASH_BITS);
  return base64Url(new Uint8Array(bits));
}

function fromBase64Url(text) {
  const bin = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

/**
 * Hashes a password for storage.
 * @param {object} env needs PASSWORD_PEPPER
 * @param {string} password
 * @returns {Promise<string>}
 */
export async function hashPassword(env, password) {
  const pepper = pepperOf(env);
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const hash = await derive(pepper, password, salt, PBKDF2_ITERATIONS);
  return `${SCHEME}$${PBKDF2_ITERATIONS}$${base64Url(salt)}$${hash}`;
}

/**
 * Checks a password against a stored hash in constant time. Malformed or
 * missing hashes still cost one full derivation (so timing does not reveal
 * whether an account has a password) and return false.
 * @param {object} env needs PASSWORD_PEPPER
 * @param {string} password
 * @param {string | null | undefined} stored
 * @returns {Promise<boolean>}
 */
export async function verifyPassword(env, password, stored) {
  const pepper = pepperOf(env);
  const parts = typeof stored === "string" ? stored.split("$") : [];
  const iterations = Number(parts[1]);
  const valid =
    parts.length === 4 && parts[0] === SCHEME && Number.isInteger(iterations) && iterations > 0 && iterations <= PBKDF2_ITERATIONS;
  let salt;
  try {
    salt = valid ? fromBase64Url(parts[2]) : new Uint8Array(SALT_BYTES);
  } catch (_) {
    salt = new Uint8Array(SALT_BYTES);
  }
  const hash = await derive(pepper, String(password ?? ""), salt, valid ? iterations : PBKDF2_ITERATIONS);
  return valid && safeEqual(hash, parts[3]);
}

/** True when a stored hash uses older parameters and should be re-hashed after a successful login. */
export function needsRehash(stored) {
  const parts = typeof stored === "string" ? stored.split("$") : [];
  return parts[0] !== SCHEME || Number(parts[1]) !== PBKDF2_ITERATIONS;
}
