import crypto from "crypto";

// Shared secret for host-side cron calls: CRON_SECRET, falling back to the
// older MNG_CRON_SECRET.
export function getCronSecret(env = process.env) {
  return String(env.CRON_SECRET || env.MNG_CRON_SECRET || "").trim();
}

/**
 * Fails closed: without a configured secret every request is refused.
 * @returns {{ok: true} | {ok: false, status: number, reason: string}}
 */
export function authorizeCronRequest(authorizationHeader, env = process.env) {
  const secret = getCronSecret(env);
  if (!secret) return { ok: false, status: 503, reason: "not_configured" };

  const token = String(authorizationHeader || "")
    .replace(/^Bearer\s+/i, "")
    .trim();
  const expected = Buffer.from(secret);
  const given = Buffer.from(token);
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) {
    return { ok: false, status: 401, reason: "unauthorized" };
  }
  return { ok: true };
}
