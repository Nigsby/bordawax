/**
 * @fileoverview /.well-known/security.txt (RFC 9116): where to report a security problem.
 * Generated so its required Expires date always sits six months ahead.
 */

const CONTACT = "mailto:security@bordawax.com";
const VALID_DAYS = 182;

/**
 * The security.txt body for a given time.
 * @param {number} [now] epoch milliseconds
 */
export function securityTxt(now = Date.now()) {
  const expires = new Date(now + VALID_DAYS * 86_400_000);
  expires.setUTCHours(0, 0, 0, 0);
  return [
    `Contact: ${CONTACT}`,
    `Expires: ${expires.toISOString()}`,
    "Preferred-Languages: en",
    "Canonical: https://bordawax.com/.well-known/security.txt",
    "Policy: https://bordawax.com/privacy",
    "",
  ].join("\n");
}

/** GET /.well-known/security.txt */
export function handleSecurityTxt() {
  return new Response(securityTxt(), {
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=86400" },
  });
}
