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

function bearerToken(authorizationHeader) {
  return String(authorizationHeader || "")
    .replace(/^Bearer\s+/i, "")
    .trim();
}

/**
 * @returns {{ok: true} | {ok: false, status: number, reason: string}}
 */
export function authorizeCronRequest(authorizationHeader, env = process.env) {
  const secret = getCronSecret(env);
  if (!secret) return { ok: false, status: 503, reason: "not_configured" };
  const token = bearerToken(authorizationHeader);
  if (!token || !timingSafeEqual(digest(token), digest(secret))) {
    return { ok: false, status: 401, reason: "unauthorized" };
  }
  return { ok: true };
}

/** Boolean form of authorizeCronRequest. */
export function isCronAuthorized(authorizationHeader, env = process.env) {
  return authorizeCronRequest(authorizationHeader, env).ok;
}
