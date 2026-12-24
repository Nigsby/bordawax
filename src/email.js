/**
 * @fileoverview Transactional email (sign-up confirmation, password reset,
 * "already registered") via the Cloudflare Email Service `send_email` binding.
 *
 * In local development (DEV_LOGIN=1 on localhost, or no EMAIL binding while
 * DEV_LOGIN=1) messages are logged to the console instead, so tests can read
 * the links from `wrangler dev` output. In production a missing binding is a
 * 503, never a silent success.
 */

import { HttpError } from "./http.js";

const FROM = { email: "noreply@bordawax.com", name: "Bordawax" };

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

function isLocalhost(url) {
  return url.hostname === "localhost" || url.hostname === "127.0.0.1";
}

/**
 * Builds a plain-text + HTML message with one call-to-action link.
 * @param {{ greeting: string, lines: string[], link?: string, linkLabel?: string, footer: string }} parts
 */
function template({ greeting, lines, link, linkLabel, footer }) {
  const text = [greeting, "", ...lines, ...(link ? ["", link] : []), "", footer, "", "— Bordawax"].join("\n");
  const html = `<!doctype html><html><body style="font-family:system-ui,sans-serif;line-height:1.5;color:#18181b">
<p>${escapeHtml(greeting)}</p>
${lines.map((l) => `<p>${escapeHtml(l)}</p>`).join("\n")}
${link ? `<p><a href="${escapeHtml(link)}" style="display:inline-block;background:#18181b;color:#fff;padding:10px 16px;border-radius:10px;text-decoration:none">${escapeHtml(linkLabel || "Open")}</a></p><p style="font-size:12px;color:#71717a">Or paste this link into your browser: ${escapeHtml(link)}</p>` : ""}
<p style="font-size:12px;color:#71717a">${escapeHtml(footer)}</p>
<p>— Bordawax</p></body></html>`;
  return { text, html };
}

/** Email asking a new sign-up to confirm their address. */
export function verifyEmail(name, link) {
  return {
    subject: "Confirm your Bordawax account",
    link,
    ...template({
      greeting: `Hi ${name},`,
      lines: ["Confirm your email address to finish creating your Bordawax account. You'll be asked for the password you chose. The link expires in 24 hours."],
      link,
      linkLabel: "Confirm my account",
      footer: "If you didn't sign up for Bordawax, you can ignore this email; no account is created until the link is used.",
    }),
  };
}

/** Email with a password reset link. */
export function resetEmail(name, link) {
  return {
    subject: "Reset your Bordawax password",
    link,
    ...template({
      greeting: `Hi ${name},`,
      lines: ["Someone (hopefully you) asked to set a new password for your Bordawax account. The link expires in 1 hour and can be used once."],
      link,
      linkLabel: "Choose a new password",
      footer: "If you didn't ask for this, ignore this email; your password stays the same.",
    }),
  };
}

/** Email sent when someone tries to register an address that already has an account. */
export function alreadyRegisteredEmail(name, origin) {
  const link = `${origin}/#/`;
  return {
    subject: "You already have a Bordawax account",
    link,
    ...template({
      greeting: `Hi ${name},`,
      lines: [
        "Someone tried to create a new Bordawax account with this email address, but you already have one.",
        "Sign in the way you normally do, or use \u201cForgot password\u201d on the sign-in panel to set a new password.",
      ],
      link,
      linkLabel: "Go to Bordawax",
      footer: "If this wasn't you, no action is needed; nothing has changed on your account.",
    }),
  };
}

/**
 * Sends an email (or logs it in local development).
 * @param {object} env
 * @param {Request} request
 * @param {{ to: string, subject: string, text: string, html: string, link?: string }} message
 * @returns {Promise<void>}
 */
export async function sendEmail(env, request, { to, subject, text, html, link }) {
  const local = env.DEV_LOGIN === "1" && isLocalhost(new URL(request.url));
  if (local || (!env.EMAIL && env.DEV_LOGIN === "1")) {
    console.log(`[email] to=${to} subject="${subject}" link=${link || "-"}`);
    return;
  }
  if (!env.EMAIL) throw new HttpError(503, "Email sending is not configured");
  try {
    await env.EMAIL.send({ to, from: FROM, subject, text, html });
  } catch (err) {
    console.error("Email sending failed:", err?.code, err?.message);
    throw new HttpError(err?.code === "E_RATE_LIMIT_EXCEEDED" ? 429 : 503, "Could not send email, please try again later");
  }
}
