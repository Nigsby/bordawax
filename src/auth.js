/**
 * @fileoverview OAuth sign-in (Google with PKCE, GitHub), session cookies, and
 * a localhost-only development login used for testing before OAuth apps exist.
 */

import { HttpError, base64Url, cookie, parseCookies, randomId, sha256, slugify } from "./http.js";

export const SESSION_COOKIE = "bw_session";
const SESSION_DAYS = 30;
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;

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
        avatarUrl: p.avatar_url || null,
        handleHint: p.login,
      };
    },
  },
};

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

/**
 * Starts an OAuth login: stores state (+ PKCE verifier) and redirects to the provider.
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
    "INSERT INTO oauth_states (state, provider, code_verifier, redirect_to, created_at) VALUES (?, ?, ?, ?, ?)"
  )
    .bind(state, providerName, codeVerifier, redirectTo, Date.now())
    .run();

  return Response.redirect(auth.toString(), 302);
}

/**
 * Completes an OAuth login: validates state, exchanges the code, upserts the
 * user, creates a session and redirects back into the site.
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
    "DELETE FROM oauth_states WHERE state = ? AND provider = ? RETURNING code_verifier, redirect_to, created_at"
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
  const user = await upsertUser(env, providerName, profile);
  return sessionRedirect(env, user.id, safeRedirect(saved.redirect_to), url);
}

/**
 * Development-only login (no OAuth): requires DEV_LOGIN=1 *and* a localhost request.
 * @param {Request} request
 * @param {object} env
 * @returns {Promise<Response>}
 */
export async function devLogin(request, env) {
  const url = new URL(request.url);
  if (env.DEV_LOGIN !== "1" || !isLocalhost(url)) throw new HttpError(404, "Not found");
  const name = (url.searchParams.get("name") || "Dev User").slice(0, 60);
  const user = await upsertUser(env, "dev", {
    providerId: slugify(name) || "dev-user",
    name,
    email: null,
    avatarUrl: null,
    handleHint: name,
  });
  return sessionRedirect(env, user.id, safeRedirect(url.searchParams.get("redirect") || "/"), url);
}

/** Creates or updates a user from a provider profile, assigning a unique handle. */
async function upsertUser(env, provider, profile) {
  const existing = await env.DB.prepare("SELECT * FROM users WHERE provider = ? AND provider_id = ?")
    .bind(provider, profile.providerId)
    .first();
  if (existing) {
    await env.DB.prepare("UPDATE users SET name = ?, email = ?, avatar_url = ? WHERE id = ?")
      .bind(profile.name, profile.email, profile.avatarUrl, existing.id)
      .run();
    return existing;
  }

  const base = slugify(profile.handleHint || profile.name).slice(0, 30) || "listener";
  let handle = base;
  for (let i = 2; await env.DB.prepare("SELECT 1 FROM users WHERE handle = ?").bind(handle).first(); i++) {
    handle = `${base}-${i}`;
  }
  const user = {
    id: randomId(),
    provider,
    provider_id: profile.providerId,
    handle,
    name: profile.name,
    email: profile.email,
    avatar_url: profile.avatarUrl,
    is_admin: 0,
  };
  await env.DB.prepare(
    "INSERT INTO users (id, provider, provider_id, handle, name, email, avatar_url, is_admin, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)"
  )
    .bind(user.id, provider, user.provider_id, handle, user.name, user.email, user.avatar_url, Date.now())
    .run();
  return user;
}

/** Creates a session row (hashed token) and redirects with the session cookie set. */
async function sessionRedirect(env, userId, redirectTo, url) {
  const token = randomId(32);
  const now = Date.now();
  await env.DB.prepare("INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)")
    .bind(await sha256(token), userId, now, now + SESSION_DAYS * 86400_000)
    .run();
  return new Response(null, {
    status: 302,
    headers: {
      Location: redirectTo,
      "Set-Cookie": cookie(SESSION_COOKIE, token, {
        maxAge: SESSION_DAYS * 86400,
        secure: url.protocol === "https:",
      }),
      "Cache-Control": "no-store",
    },
  });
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

/** Deletes the current session and clears the cookie. */
export async function logout(request, env) {
  const url = new URL(request.url);
  const token = parseCookies(request)[SESSION_COOKIE];
  if (token) await env.DB.prepare("DELETE FROM sessions WHERE id = ?").bind(await sha256(token)).run();
  return new Response(null, {
    status: 204,
    headers: {
      "Set-Cookie": cookie(SESSION_COOKIE, "", { maxAge: 0, secure: url.protocol === "https:" }),
      "Cache-Control": "no-store",
    },
  });
}

export { base64Url };
