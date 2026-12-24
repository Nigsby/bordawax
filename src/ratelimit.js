/**
 * @fileoverview Workers Rate Limiting wrapper for sign-in endpoints. Degrades
 * gracefully: with no AUTH_LIMITER binding (or if the binding errors) requests
 * are allowed, so a misconfiguration never locks everyone out.
 */

import { HttpError } from "./http.js";

/**
 * Consumes one unit from each key; throws 429 if any key is over its limit.
 * @param {object} env
 * @param {string[]} keys e.g. ["login:ip:1.2.3.4", "login:email:a@b.c"]
 * @returns {Promise<void>}
 */
export async function rateLimit(env, keys) {
  const limiter = env.AUTH_LIMITER;
  if (!limiter || typeof limiter.limit !== "function") return;
  for (const key of keys) {
    let success = true;
    try {
      ({ success } = await limiter.limit({ key }));
    } catch (err) {
      console.error("Rate limiter failed:", err?.message);
      continue;
    }
    if (!success) throw new HttpError(429, "Too many attempts. Please wait a minute and try again.");
  }
}

/** Rate-limit keys for an auth action: always per client IP, plus per email when given. */
export function authKeys(action, request, email) {
  const ip = request.headers.get("CF-Connecting-IP") || "local";
  const keys = [`${action}:ip:${ip}`];
  if (email) keys.push(`${action}:email:${email}`);
  return keys;
}
