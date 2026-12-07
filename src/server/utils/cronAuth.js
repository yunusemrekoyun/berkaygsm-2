import { createHash, timingSafeEqual } from "crypto";

// Shared check for /api/cron/* endpoints: "Authorization: Bearer <secret>".
// The secret is CRON_SECRET, or MNG_CRON_SECRET when CRON_SECRET is not set
// (one secret for every host timer). Fails closed: with no secret configured
// every request is rejected.

export function getCronSecret(env = process.env) {
  return String(env.CRON_SECRET || env.MNG_CRON_SECRET || "").trim();
}

function digest(value) {
  return createHash("sha256").update(String(value)).digest();
}

/**
 * @param {string|null|undefined} authorizationHeader
 * @returns {boolean}
 */
export function isCronAuthorized(authorizationHeader, env = process.env) {
  const secret = getCronSecret(env);
  if (!secret) return false;
  const token = String(authorizationHeader || "")
    .replace(/^Bearer\s+/i, "")
    .trim();
  if (!token) return false;
  return timingSafeEqual(digest(token), digest(secret));
}
