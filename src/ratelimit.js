/**
 * @fileoverview Workers Rate Limiting wrapper for sign-in and comment
 * endpoints. Degrades gracefully: with no limiter binding (or if the binding
 * errors) requests are allowed, so a misconfiguration never locks everyone out.
 */

import { HttpError } from "./http.js";

/**
 * Consumes one unit from each key; throws 429 if any key is over its limit.
 * @param {object} env
 * @param {string[]} keys e.g. ["login:ip:1.2.3.4", "login:email:a@b.c"]
 * @param {{ binding?: string, message?: string }} [options] defaults to AUTH_LIMITER
 * @returns {Promise<void>}
 */
export async function rateLimit(env, keys, { binding = "AUTH_LIMITER", message = "Too many attempts. Please wait a minute and try again." } = {}) {
  const limiter = env[binding];
  if (!limiter || typeof limiter.limit !== "function") return;
  for (const key of keys) {
    let success = true;
    try {
      ({ success } = await limiter.limit({ key }));
    } catch (err) {
      console.error("Rate limiter failed:", err?.message);
      continue;
    }
    if (!success) throw new HttpError(429, message);
  }
}

/** Rate-limit keys for an auth action: always per client IP, plus per email when given. */
export function authKeys(action, request, email) {
  const ip = request.headers.get("CF-Connecting-IP") || "local";
  const keys = [`${action}:ip:${ip}`];
  if (email) keys.push(`${action}:email:${email}`);
  return keys;
}
