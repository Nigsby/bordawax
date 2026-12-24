/**
 * @fileoverview Sign-in: OAuth (Google and Facebook with PKCE, GitHub), email +
 * password accounts with emailed confirmation and reset links, connecting and
 * disconnecting sign-in methods, session cookies, account deletion, and a
 * localhost-only development login used for testing before OAuth apps exist.
 *
 * Account linking rules (see decideIdentity):
 *   - one account per verified email address;
 *   - a provider that vouches for the email (Google, GitHub, our own email
 *     link) is linked automatically to the account with that verified email;
 *   - Facebook does not report whether an email is verified, so a new Facebook
 *     sign-in whose email matches an existing account is refused (connect it
 *     from Account instead);
 *   - unconfirmed email sign-ups create no user at all (pre-hijack protection).
 */

import { sendEmail, alreadyRegisteredEmail, resetEmail, verifyEmail } from "./email.js";
import { HttpError, base64Url, cleanText, cookie, json, parseCookies, randomId, sha256, slugify } from "./http.js";
import { checkPasswordRules, hashPassword, needsRehash, verifyPassword } from "./password.js";

export const SESSION_COOKIE = "bw_session";
const SESSION_DAYS = 30;
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const VERIFY_TTL_MS = 24 * 3600_000;
const RESET_TTL_MS = 3600_000;
const MAX_EMAIL_LENGTH = 254;

/** Same body whatever the email's state, so responses never reveal who has an account. */
const CHECK_EMAIL = { ok: true, message: "Check your email for a link to continue." };

const PROVIDERS = {
  google: {
    authorize: "https://accounts.google.com/o/oauth2/v2/auth",
    token: "https://oauth2.googleapis.com/token",
    scope: "openid email profile",
    pkce: true,
    clientId: (env) => env.GOOGLE_CLIENT_ID,
    clientSecret: (env) => env.GOOGLE_CLIENT_SECRET,
    async profile(accessToken) {
      const res = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!res.ok) throw new HttpError(502, "Could not read Google profile");
      const p = await res.json();
      return {
        providerId: String(p.sub),
        name: p.name || p.email || "Google user",
        email: p.email_verified ? p.email : null,
        emailVerified: Boolean(p.email_verified),
        avatarUrl: p.picture || null,
        handleHint: p.email ? p.email.split("@")[0] : p.name,
      };
    },
  },
  github: {
    authorize: "https://github.com/login/oauth/authorize",
    token: "https://github.com/login/oauth/access_token",
    scope: "read:user user:email",
    pkce: false,
    clientId: (env) => env.GITHUB_CLIENT_ID,
    clientSecret: (env) => env.GITHUB_CLIENT_SECRET,
    async profile(accessToken) {
      const headers = {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/vnd.github+json",
        "User-Agent": "bordawax",
      };
      const res = await fetch("https://api.github.com/user", { headers });
      if (!res.ok) throw new HttpError(502, "Could not read GitHub profile");
      const p = await res.json();
      let email = null;
      const emails = await fetch("https://api.github.com/user/emails", { headers });
      if (emails.ok) {
        const list = await emails.json();
        email = list.find((e) => e.primary && e.verified)?.email || null;
      }
      return {
        providerId: String(p.id),
        name: p.name || p.login,
        email,
        emailVerified: Boolean(email),
        avatarUrl: p.avatar_url || null,
        handleHint: p.login,
      };
    },
  },
  facebook: {
    authorize: "https://www.facebook.com/v27.0/dialog/oauth",
    token: "https://graph.facebook.com/v27.0/oauth/access_token",
    scope: "public_profile email",
    pkce: true,
    clientId: (env) => env.FACEBOOK_CLIENT_ID,
    clientSecret: (env) => env.FACEBOOK_CLIENT_SECRET,
    async profile(accessToken) {
      const res = await fetch("https://graph.facebook.com/v27.0/me?fields=id,name,email,picture.type(large)", {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!res.ok) throw new HttpError(502, "Could not read Facebook profile");
      const p = await res.json();
      return {
        providerId: String(p.id),
        name: p.name || "Facebook user",
        email: p.email || null,
        // Facebook does not say whether the email is verified: never auto-link on it.
        emailVerified: false,
        avatarUrl: p.picture?.data?.url || null,
        handleHint: p.name,
      };
    },
  },
};

/** Providers a user can connect from the Account page. */
export const OAUTH_PROVIDERS = Object.keys(PROVIDERS);

/** Only allow redirects back to a path on this site (no open redirects). */
export function safeRedirect(target) {
  if (typeof target !== "string" || !target.startsWith("/") || target.startsWith("//") || target.includes("\\")) {
    return "/";
  }
  return target;
}

function isLocalhost(url) {
  return url.hostname === "localhost" || url.hostname === "127.0.0.1";
}

/** Lower-cased, trimmed email, or null if it doesn't look like one. */
export function normalizeEmail(value) {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  if (email.length > MAX_EMAIL_LENGTH || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  return email;
}

// ---------------------------------------------------------------------------
// Identity resolution (shared by OAuth callbacks and dev login)
// ---------------------------------------------------------------------------

/**
 * Pure account-linking decision.
 * @param {{ identityUserId: string | null, linkUserId: string | null, email: string | null,
 *           emailVerified: boolean, verifiedOwnerId: string | null, anyOwnerId: string | null }} facts
 *   identityUserId: user already holding this (provider, provider_id);
 *   verifiedOwnerId: user whose *verified* email equals `email`;
 *   anyOwnerId: any user with that email, verified or not.
 * @returns {{ action: "login" | "link" | "create" | "refuse", userId?: string, code?: string }}
 */
export function decideIdentity({ identityUserId, linkUserId, email, emailVerified, verifiedOwnerId, anyOwnerId }) {
  if (linkUserId) {
    if (identityUserId && identityUserId !== linkUserId) return { action: "refuse", code: "identity-taken" };
    if (identityUserId) return { action: "login", userId: identityUserId };
    return { action: "link", userId: linkUserId };
  }
  if (identityUserId) return { action: "login", userId: identityUserId };
  if (email && emailVerified && verifiedOwnerId) return { action: "link", userId: verifiedOwnerId };
  if (email && !emailVerified && anyOwnerId) return { action: "refuse", code: "email-exists" };
  return { action: "create" };
}

/** User-facing messages for refused sign-ins (the front end shows them by code). */
export const REFUSAL_MESSAGES = {
  "identity-taken": "That account is already connected to a different Bordawax account.",
  "email-exists": "An account with this email already exists. Sign in that way, then connect Facebook under Account.",
};

async function uniqueHandle(env, hint) {
  const base = slugify(hint || "").slice(0, 30) || "listener";
  let handle = base;
  for (let i = 2; await env.DB.prepare("SELECT 1 FROM users WHERE handle = ?").bind(handle).first(); i++) {
    handle = `${base}-${i}`;
  }
  return handle;
}

async function createUser(env, { name, email, emailVerified, avatarUrl, passwordHash, handleHint }) {
  const id = randomId();
  await env.DB.prepare(
    `INSERT INTO users (id, handle, name, email, email_verified, avatar_url, password_hash, is_admin, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)`
  )
    .bind(id, await uniqueHandle(env, handleHint || name), name, email, emailVerified ? 1 : 0, avatarUrl, passwordHash, Date.now())
    .run();
  return { id };
}

/**
 * Finds, links or creates the user for an external identity.
 * @param {object} env
 * @param {string} provider
 * @param {{ providerId: string, name: string, email: string | null, emailVerified: boolean,
 *           avatarUrl: string | null, handleHint?: string }} profile
 * @param {string | null} [linkUserId] signed-in user connecting this provider
 * @returns {Promise<{ id: string }>}
 */
export async function resolveIdentity(env, provider, profile, linkUserId = null) {
  const email = normalizeEmail(profile.email);
  const emailVerified = Boolean(email && profile.emailVerified);
  const identity = await env.DB.prepare("SELECT user_id FROM identities WHERE provider = ? AND provider_id = ?")
    .bind(provider, profile.providerId)
    .first();
  const verifiedOwner = email
    ? await env.DB.prepare("SELECT id FROM users WHERE email = ? AND email_verified = 1").bind(email).first()
    : null;
  const anyOwner = email ? await env.DB.prepare("SELECT id FROM users WHERE email = ? LIMIT 1").bind(email).first() : null;

  const decision = decideIdentity({
    identityUserId: identity?.user_id || null,
    linkUserId,
    email,
    emailVerified,
    verifiedOwnerId: verifiedOwner?.id || null,
    anyOwnerId: anyOwner?.id || null,
  });

  if (decision.action === "refuse") {
    const err = new HttpError(409, REFUSAL_MESSAGES[decision.code]);
    err.code = decision.code;
    throw err;
  }

  let userId = decision.userId;
  if (decision.action === "create") {
    ({ id: userId } = await createUser(env, { ...profile, email, emailVerified, passwordHash: null }));
  }
  if (decision.action === "create" || decision.action === "link") {
    await env.DB.prepare("INSERT INTO identities (provider, provider_id, user_id, email, created_at) VALUES (?, ?, ?, ?, ?)")
      .bind(provider, profile.providerId, userId, email, Date.now())
      .run();
  } else {
    await env.DB.prepare("UPDATE identities SET email = ? WHERE provider = ? AND provider_id = ?")
      .bind(email, provider, profile.providerId)
      .run();
  }

  // Fill in a missing avatar, and adopt a verified email if this account has none
  // verified yet (and no other account owns it).
  await env.DB.prepare("UPDATE users SET avatar_url = COALESCE(avatar_url, ?) WHERE id = ?").bind(profile.avatarUrl, userId).run();
  if (emailVerified && (!verifiedOwner || verifiedOwner.id === userId)) {
    await env.DB.prepare(
      "UPDATE users SET email = ?, email_verified = 1 WHERE id = ? AND (email_verified = 0 OR email IS NULL)"
    )
      .bind(email, userId)
      .run();
  } else if (email) {
    await env.DB.prepare("UPDATE users SET email = ? WHERE id = ? AND email IS NULL").bind(email, userId).run();
  }
  return { id: userId };
}

// ---------------------------------------------------------------------------
// OAuth
// ---------------------------------------------------------------------------

/**
 * Starts an OAuth login: stores state (+ PKCE verifier) and redirects to the provider.
 * With `?link=1` a signed-in user connects the provider to their account instead.
 * @param {string} providerName
 * @param {Request} request
 * @param {object} env
 * @returns {Promise<Response>}
 */
export async function startLogin(providerName, request, env) {
  const provider = PROVIDERS[providerName];
  if (!provider) throw new HttpError(404, "Unknown sign-in provider");
  const clientId = provider.clientId(env);
  if (!clientId || !provider.clientSecret(env)) {
    throw new HttpError(503, `${providerName} sign-in is not configured yet`);
  }

  const url = new URL(request.url);
  let linkUserId = null;
  if (url.searchParams.get("link") === "1") {
    const user = await currentUser(request, env);
    if (!user) throw new HttpError(401, "Sign in required");
    linkUserId = user.id;
  }
  const state = randomId(24);
  const redirectTo = safeRedirect(url.searchParams.get("redirect") || "/");
  let codeVerifier = null;

  const auth = new URL(provider.authorize);
  auth.searchParams.set("client_id", clientId);
  auth.searchParams.set("redirect_uri", `${url.origin}/api/auth/${providerName}/callback`);
  auth.searchParams.set("response_type", "code");
  auth.searchParams.set("scope", provider.scope);
  auth.searchParams.set("state", state);
  if (provider.pkce) {
    codeVerifier = randomId(48);
    auth.searchParams.set("code_challenge", await sha256(codeVerifier));
    auth.searchParams.set("code_challenge_method", "S256");
  }

  await env.DB.prepare(
    "INSERT INTO oauth_states (state, provider, code_verifier, redirect_to, created_at, link_user_id) VALUES (?, ?, ?, ?, ?, ?)"
  )
    .bind(state, providerName, codeVerifier, redirectTo, Date.now(), linkUserId)
    .run();

  return Response.redirect(auth.toString(), 302);
}

/**
 * Completes an OAuth login: validates state, exchanges the code, resolves the
 * user (or attaches the identity when linking), creates a session and
 * redirects back into the site. Refusals redirect to `#/auth-error/<code>`.
 * @param {string} providerName
 * @param {Request} request
 * @param {object} env
 * @returns {Promise<Response>}
 */
export async function finishLogin(providerName, request, env) {
  const provider = PROVIDERS[providerName];
  if (!provider) throw new HttpError(404, "Unknown sign-in provider");
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (!code || !state) throw new HttpError(400, "Missing code or state");

  // Single-use state: delete it whether or not it is still valid.
  const saved = await env.DB.prepare(
    "DELETE FROM oauth_states WHERE state = ? AND provider = ? RETURNING code_verifier, redirect_to, created_at, link_user_id"
  )
    .bind(state, providerName)
    .first();
  if (!saved || Date.now() - saved.created_at > OAUTH_STATE_TTL_MS) {
    throw new HttpError(400, "Sign-in link expired, please try again");
  }

  const body = new URLSearchParams({
    client_id: provider.clientId(env),
    client_secret: provider.clientSecret(env),
    code,
    redirect_uri: `${url.origin}/api/auth/${providerName}/callback`,
    grant_type: "authorization_code",
  });
  if (provider.pkce) body.set("code_verifier", saved.code_verifier);

  const tokenRes = await fetch(provider.token, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body,
  });
  const token = tokenRes.ok ? await tokenRes.json() : null;
  if (!token?.access_token) throw new HttpError(502, "Sign-in failed while exchanging the code");

  const profile = await provider.profile(token.access_token);
  return identityRedirect(env, request, providerName, profile, saved.link_user_id, saved.redirect_to);
}

/** Resolves an identity, then signs in (or, when linking, keeps the session) and redirects. */
async function identityRedirect(env, request, providerName, profile, linkUserId, redirectTo) {
  const url = new URL(request.url);
  let user;
  try {
    user = await resolveIdentity(env, providerName, profile, linkUserId);
  } catch (err) {
    if (err instanceof HttpError && err.code) return redirect(`/#/auth-error/${err.code}`);
    throw err;
  }
  if (linkUserId) return redirect("/#/account");
  const session = await createSession(env, user.id, url);
  return redirect(safeRedirect(redirectTo), { "Set-Cookie": session.cookie });
}

function redirect(location, headers = {}) {
  return new Response(null, { status: 302, headers: { Location: location, "Cache-Control": "no-store", ...headers } });
}

/**
 * Development-only login (no OAuth): requires DEV_LOGIN=1 *and* a localhost request.
 * Optional `email` is treated as verified (to exercise linking); `link=1`
 * connects the dev identity to the signed-in user.
 * @param {Request} request
 * @param {object} env
 * @returns {Promise<Response>}
 */
export async function devLogin(request, env) {
  const url = new URL(request.url);
  if (env.DEV_LOGIN !== "1" || !isLocalhost(url)) throw new HttpError(404, "Not found");
  const name = (url.searchParams.get("name") || "Dev User").slice(0, 60);
  const email = normalizeEmail(url.searchParams.get("email"));
  let linkUserId = null;
  if (url.searchParams.get("link") === "1") {
    const user = await currentUser(request, env);
    if (!user) throw new HttpError(401, "Sign in required");
    linkUserId = user.id;
  }
  const profile = {
    providerId: slugify(name) || "dev-user",
    name,
    email,
    emailVerified: Boolean(email),
    avatarUrl: null,
    handleHint: name,
  };
  return identityRedirect(env, request, "dev", profile, linkUserId, url.searchParams.get("redirect") || "/");
}

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

/**
 * Creates a session row (only the token's hash is stored) and returns the
 * Set-Cookie value carrying the raw token.
 * @param {object} env
 * @param {string} userId
 * @param {URL} url
 * @returns {Promise<{ cookie: string }>}
 */
export async function createSession(env, userId, url) {
  const token = randomId(32);
  const now = Date.now();
  await env.DB.prepare("INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)")
    .bind(await sha256(token), userId, now, now + SESSION_DAYS * 86400_000)
    .run();
  return { cookie: cookie(SESSION_COOKIE, token, { maxAge: SESSION_DAYS * 86400, secure: url.protocol === "https:" }) };
}

/** JSON response that also signs the user in. */
async function sessionJson(env, userId, request, data = { ok: true }) {
  const session = await createSession(env, userId, new URL(request.url));
  return json(data, 200, { "Set-Cookie": session.cookie });
}

/** Hash of the current session token (to keep this session when revoking others). */
async function currentSessionId(request) {
  const token = parseCookies(request)[SESSION_COOKIE];
  return token ? sha256(token) : null;
}

/**
 * Resolves the signed-in user from the session cookie, or null.
 * @param {Request} request
 * @param {object} env
 * @returns {Promise<object | null>}
 */
export async function currentUser(request, env) {
  const token = parseCookies(request)[SESSION_COOKIE];
  if (!token) return null;
  return env.DB.prepare(
    `SELECT u.id, u.handle, u.name, u.avatar_url, u.is_admin
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.id = ? AND s.expires_at > ?`
  )
    .bind(await sha256(token), Date.now())
    .first();
}

function clearSessionCookie(url) {
  return cookie(SESSION_COOKIE, "", { maxAge: 0, secure: url.protocol === "https:" });
}

/** Deletes the current session and clears the cookie. */
export async function logout(request, env) {
  const url = new URL(request.url);
  const token = parseCookies(request)[SESSION_COOKIE];
  if (token) await env.DB.prepare("DELETE FROM sessions WHERE id = ?").bind(await sha256(token)).run();
  return new Response(null, {
    status: 204,
    headers: { "Set-Cookie": clearSessionCookie(url), "Cache-Control": "no-store" },
  });
}

// ---------------------------------------------------------------------------
// Email + password
// ---------------------------------------------------------------------------

async function insertEmailToken(env, { purpose, email, userId = null, name = null, passwordHash = null, ttl }) {
  const token = randomId(32);
  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO email_tokens (id, purpose, email, user_id, name, password_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
  )
    .bind(await sha256(token), purpose, email, userId, name, passwordHash, now, now + ttl)
    .run();
  return token;
}

async function findEmailToken(env, purpose, token) {
  if (typeof token !== "string" || !token || token.length > 100) return null;
  return env.DB.prepare("SELECT * FROM email_tokens WHERE id = ? AND purpose = ? AND expires_at > ?")
    .bind(await sha256(token), purpose, Date.now())
    .first();
}

/** Verified account for an email (password and OAuth accounts alike), or null. */
function verifiedUserByEmail(env, email) {
  return env.DB.prepare("SELECT id, name, password_hash FROM users WHERE email = ? AND email_verified = 1").bind(email).first();
}

/**
 * Validates and normalises a register/login body's email.
 * @returns {string}
 */
export function requireEmail(value) {
  const email = normalizeEmail(value);
  if (!email) throw new HttpError(400, "Enter a valid email address");
  return email;
}

/**
 * Starts an email sign-up. No user is created until the emailed link is
 * opened and the password re-entered; the pending name and password hash live
 * on the single-use token. If the email already has an account, that inbox is
 * told so instead. The response is identical either way.
 * @param {Request} request
 * @param {object} env
 * @param {{ email: string, password: string, name?: string }} body
 * @returns {Promise<Response>}
 */
export async function register(request, env, body) {
  const email = requireEmail(body.email);
  const ruleError = checkPasswordRules(body.password, email);
  if (ruleError) throw new HttpError(400, ruleError);
  const name = cleanText(body.name, 60) || email.split("@")[0];
  const passwordHash = await hashPassword(env, body.password);
  const origin = new URL(request.url).origin;

  const existing = await verifiedUserByEmail(env, email);
  if (existing) {
    await sendEmail(env, request, { to: email, ...alreadyRegisteredEmail(existing.name, origin) });
  } else {
    await env.DB.prepare("DELETE FROM email_tokens WHERE purpose = 'verify' AND email = ?").bind(email).run();
    const token = await insertEmailToken(env, { purpose: "verify", email, name, passwordHash, ttl: VERIFY_TTL_MS });
    await sendEmail(env, request, { to: email, ...verifyEmail(name, `${origin}/#/verify/${token}`) });
  }
  return json(CHECK_EMAIL, 202);
}

/**
 * Confirms a sign-up: the link token plus the password chosen at sign-up.
 * Creates the user (email verified) and signs them in.
 * @param {Request} request
 * @param {object} env
 * @param {{ token: string, password: string }} body
 * @returns {Promise<Response>}
 */
export async function confirmRegistration(request, env, body) {
  const pending = await findEmailToken(env, "verify", body.token);
  if (!pending) throw new HttpError(400, "This link is invalid or has expired. Please sign up again.");
  if (!(await verifyPassword(env, body.password, pending.password_hash))) {
    throw new HttpError(400, "That isn't the password you chose when signing up");
  }
  // Consume the token atomically; a concurrent confirm gets nothing back.
  const claimed = await env.DB.prepare("DELETE FROM email_tokens WHERE id = ? RETURNING id").bind(pending.id).first();
  if (!claimed) throw new HttpError(400, "This link has already been used");

  if (await verifiedUserByEmail(env, pending.email)) {
    throw new HttpError(409, "An account with this email already exists. Sign in instead.");
  }
  const { id } = await createUser(env, {
    name: pending.name,
    email: pending.email,
    emailVerified: true,
    avatarUrl: null,
    passwordHash: pending.password_hash,
    handleHint: pending.name,
  });
  await env.DB.prepare("DELETE FROM email_tokens WHERE purpose = 'verify' AND email = ?").bind(pending.email).run();
  return sessionJson(env, id, request);
}

/**
 * Email + password sign-in. One generic error for unknown email, no password
 * set, or wrong password; a dummy hash runs when there is nothing to compare.
 * @param {Request} request
 * @param {object} env
 * @param {{ email: string, password: string }} body
 * @returns {Promise<Response>}
 */
export async function passwordLogin(request, env, body) {
  const email = requireEmail(body.email);
  const user = await verifiedUserByEmail(env, email);
  const ok = await verifyPassword(env, typeof body.password === "string" ? body.password : "", user?.password_hash);
  if (!user || !ok) throw new HttpError(401, "Incorrect email or password");
  if (needsRehash(user.password_hash)) {
    await env.DB.prepare("UPDATE users SET password_hash = ? WHERE id = ?").bind(await hashPassword(env, body.password), user.id).run();
  }
  return sessionJson(env, user.id, request);
}

/**
 * Emails a 1-hour reset link to the account with this verified email (which
 * also lets Google/GitHub-only users add a password). Same response always.
 * @param {Request} request
 * @param {object} env
 * @param {{ email: string }} body
 * @returns {Promise<Response>}
 */
export async function forgotPassword(request, env, body) {
  const email = requireEmail(body.email);
  const user = await verifiedUserByEmail(env, email);
  if (user) {
    const token = await insertEmailToken(env, { purpose: "reset", email, userId: user.id, ttl: RESET_TTL_MS });
    await sendEmail(env, request, { to: email, ...resetEmail(user.name, `${new URL(request.url).origin}/#/reset/${token}`) });
  }
  return json(CHECK_EMAIL, 202);
}

/**
 * Sets a new password from a reset link, revokes every existing session and
 * signs in on this device.
 * @param {Request} request
 * @param {object} env
 * @param {{ token: string, password: string }} body
 * @returns {Promise<Response>}
 */
export async function resetPassword(request, env, body) {
  const pending = await findEmailToken(env, "reset", body.token);
  if (!pending || !pending.user_id) throw new HttpError(400, "This link is invalid or has expired. Please request a new one.");
  const ruleError = checkPasswordRules(body.password, pending.email);
  if (ruleError) throw new HttpError(400, ruleError);
  const passwordHash = await hashPassword(env, body.password);
  const claimed = await env.DB.prepare("DELETE FROM email_tokens WHERE id = ? RETURNING user_id").bind(pending.id).first();
  if (!claimed) throw new HttpError(400, "This link has already been used");

  await env.DB.batch([
    env.DB.prepare("UPDATE users SET password_hash = ?, email_verified = 1 WHERE id = ?").bind(passwordHash, claimed.user_id),
    env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(claimed.user_id),
    env.DB.prepare("DELETE FROM email_tokens WHERE purpose = 'reset' AND user_id = ?").bind(claimed.user_id),
  ]);
  return sessionJson(env, claimed.user_id, request);
}

/**
 * Sets or changes the signed-in user's password. The current password is
 * required when one exists; other sessions are signed out.
 * @param {Request} request
 * @param {object} env
 * @param {{ id: string }} user
 * @param {{ currentPassword?: string, newPassword: string }} body
 * @returns {Promise<Response>}
 */
export async function changePassword(request, env, user, body) {
  const row = await env.DB.prepare("SELECT email, email_verified, password_hash FROM users WHERE id = ?").bind(user.id).first();
  if (!row.email || !row.email_verified) {
    throw new HttpError(400, "A password needs a verified email address. Connect Google or GitHub first.");
  }
  if (row.password_hash && !(await verifyPassword(env, String(body.currentPassword ?? ""), row.password_hash))) {
    throw new HttpError(400, "Current password is incorrect");
  }
  const ruleError = checkPasswordRules(body.newPassword, row.email);
  if (ruleError) throw new HttpError(400, ruleError);
  const passwordHash = await hashPassword(env, body.newPassword);
  await env.DB.batch([
    env.DB.prepare("UPDATE users SET password_hash = ? WHERE id = ?").bind(passwordHash, user.id),
    env.DB.prepare("DELETE FROM sessions WHERE user_id = ? AND id != ?").bind(user.id, (await currentSessionId(request)) || ""),
  ]);
  return json({ ok: true });
}

// ---------------------------------------------------------------------------
// Account management
// ---------------------------------------------------------------------------

/**
 * Sign-in methods and email state for the Account page and /api/me.
 * @param {object} env
 * @param {string} userId
 */
export async function accountDetails(env, userId) {
  const row = await env.DB.prepare("SELECT email, email_verified, password_hash FROM users WHERE id = ?").bind(userId).first();
  const { results } = await env.DB.prepare("SELECT provider, email, created_at FROM identities WHERE user_id = ? ORDER BY created_at")
    .bind(userId)
    .all();
  return {
    email: row?.email || null,
    emailVerified: Boolean(row?.email_verified),
    hasPassword: Boolean(row?.password_hash),
    identities: results.map((r) => ({ provider: r.provider, email: r.email, connectedAt: r.created_at })),
  };
}

/**
 * Disconnects a provider, refusing if it would leave no way to sign in.
 * @param {object} env
 * @param {{ id: string }} user
 * @param {string} provider
 * @returns {Promise<Response>}
 */
export async function disconnectIdentity(env, user, provider) {
  const details = await accountDetails(env, user.id);
  const matching = details.identities.filter((i) => i.provider === provider).length;
  if (!matching) throw new HttpError(404, "That sign-in method isn't connected");
  if (!details.hasPassword && details.identities.length - matching < 1) {
    throw new HttpError(409, "You can't remove your only way to sign in. Set a password or connect another account first.");
  }
  await env.DB.prepare("DELETE FROM identities WHERE user_id = ? AND provider = ?").bind(user.id, provider).run();
  return json({ ok: true });
}

/**
 * Permanently deletes the signed-in user. Sessions, identities, lists, list
 * items, submissions and email tokens go with it (ON DELETE CASCADE).
 * @param {Request} request
 * @param {object} env
 * @param {{ id: string }} user
 * @param {{ confirm?: string }} body
 * @returns {Promise<Response>}
 */
export async function deleteAccount(request, env, user, body) {
  if (body?.confirm !== "DELETE") throw new HttpError(400, 'Type DELETE to confirm');
  await env.DB.batch([
    // The user's reports cascade away with them; keep other people's report counts in step.
    env.DB.prepare(
      "UPDATE comments SET report_count = MAX(report_count - 1, 0) WHERE id IN (SELECT comment_id FROM comment_reports WHERE user_id = ?)"
    ).bind(user.id),
    // Comments, reports, lists, sessions and identities cascade from users.
    env.DB.prepare("DELETE FROM users WHERE id = ?").bind(user.id),
  ]);
  return json({ ok: true }, 200, { "Set-Cookie": clearSessionCookie(new URL(request.url)) });
}

/** Removes expired sessions, OAuth states and email tokens (hourly cron). */
export async function cleanupExpired(env) {
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions WHERE expires_at <= ?").bind(now),
    env.DB.prepare("DELETE FROM oauth_states WHERE created_at <= ?").bind(now - OAUTH_STATE_TTL_MS),
    env.DB.prepare("DELETE FROM email_tokens WHERE expires_at <= ?").bind(now),
  ]);
}

export { base64Url };
