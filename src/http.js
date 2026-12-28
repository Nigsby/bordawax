/**
 * @fileoverview Small HTTP, crypto and validation helpers shared by the Worker.
 */

/** JSON response with no-store caching (API responses are per-user by default). */
export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...headers,
    },
  });
}

/** Error response in a consistent `{ error }` shape. */
export function error(status, message) {
  return json({ error: message }, status);
}

/** Thrown inside route handlers to short-circuit with an HTTP error. */
export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/**
 * Parses a JSON request body, rejecting oversized or malformed payloads.
 * @param {Request} request
 * @param {number} [maxBytes]
 * @returns {Promise<any>}
 */
export async function readJson(request, maxBytes = 64 * 1024) {
  const type = request.headers.get("Content-Type") || "";
  if (!type.toLowerCase().startsWith("application/json")) {
    throw new HttpError(415, "Expected application/json");
  }
  const text = await request.text();
  if (text.length > maxBytes) throw new HttpError(413, "Request body too large");
  try {
    return JSON.parse(text);
  } catch (_) {
    throw new HttpError(400, "Invalid JSON");
  }
}

/** Random URL-safe identifier (default 128 bits). */
export function randomId(bytes = 16) {
  const buf = crypto.getRandomValues(new Uint8Array(bytes));
  return base64Url(buf);
}

/** Base64url encoding without padding. */
export function base64Url(bytes) {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** SHA-256 digest, returned as base64url. */
export async function sha256(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return base64Url(new Uint8Array(digest));
}

/** Constant-time string comparison for secrets/tokens. */
export function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Parses the Cookie header into a plain object. */
export function parseCookies(request) {
  const out = {};
  const header = request.headers.get("Cookie") || "";
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key) out[key] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

/**
 * Serialises a Set-Cookie value. Cookies are always HttpOnly + SameSite=Lax;
 * Secure is added on https origins (omitted for http://localhost development).
 */
export function cookie(name, value, { maxAge, secure = true, path = "/" } = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`, `Path=${path}`, "HttpOnly", "SameSite=Lax"];
  if (secure) parts.push("Secure");
  if (maxAge !== undefined) parts.push(`Max-Age=${maxAge}`);
  return parts.join("; ");
}

/**
 * CSRF defence for state-changing requests: the Origin header (or, failing
 * that, the Referer) must match the site's own origin.
 * @param {Request} request
 * @param {string} siteOrigin
 * @returns {boolean}
 */
export function isSameOrigin(request, siteOrigin) {
  const origin = request.headers.get("Origin");
  if (origin) return origin === siteOrigin;
  const referer = request.headers.get("Referer");
  if (!referer) return false;
  try {
    return new URL(referer).origin === siteOrigin;
  } catch (_) {
    return false;
  }
}

/** Lower-case, hyphenated slug (matches the albums.json convention). */
// Letters that NFKD does not split into a base letter plus accent.
const LIGATURES = { æ: "ae", ø: "o", ß: "ss", œ: "oe", ð: "d", þ: "th", ł: "l", đ: "d" };

export function slugify(text) {
  return String(text)
    .toLowerCase()
    .replace(/[æøßœðþłđ]/g, (c) => LIGATURES[c])
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/'/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** Trims a string field and enforces a maximum length; returns "" for non-strings. */
export function cleanText(value, maxLength) {
  if (typeof value !== "string") return "";
  return value.trim().replace(/\s+/g, " ").slice(0, maxLength);
}

// Words kept lower case inside a title ("Songs in the Key of Life", "Prince and the Revolution").
const SMALL_WORDS = new Set(["a", "an", "and", "as", "at", "but", "by", "for", "from", "in", "into", "nor", "of", "on", "or", "the", "to", "vs", "via", "with", "&"]);
const ROMAN_NUMERALS = /^(ii|iii|iv|vi|vii|viii|ix|xi|xii)$/;

/**
 * Title-cases text typed entirely in lower case ("the boatman's call" -> "The Boatman's Call").
 * Anything containing a capital letter is returned unchanged, so deliberate styling such as
 * "MF DOOM", "dEUS" or "good kid, m.A.A.d city" is never overwritten.
 * @param {string} text
 * @returns {string}
 */
export function autoCapitalize(text) {
  if (!text || /\p{Lu}/u.test(text)) return text;
  const words = text.split(" ");
  return words
    .map((word, i) => {
      const bare = word.replace(/^[^\p{L}\p{N}&]+|[^\p{L}\p{N}&]+$/gu, "");
      const edge = i === 0 || i === words.length - 1 || /[:\-–—(]$/.test(words[i - 1] || "");
      if (!edge && SMALL_WORDS.has(bare)) return word;
      if (ROMAN_NUMERALS.test(bare)) return word.replace(bare, bare.toUpperCase());
      // Capitalise the first letter of each hyphenated part, never the letter after an apostrophe.
      return word.replace(/(^|[-–(\["“/])(\p{L})/gu, (m, pre, ch) => pre + ch.toUpperCase());
    })
    .join(" ");
}
