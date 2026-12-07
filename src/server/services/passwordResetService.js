import crypto from "crypto";
import PasswordResetToken from "../models/PasswordResetToken.js";

export const PASSWORD_RESET_TTL_MS = 30 * 60 * 1000;
const TOKEN_BYTES = 32;
const MAX_TOKEN_LENGTH = 128;

export function hashPasswordResetToken(token) {
  return crypto.createHash("sha256").update(String(token || "")).digest("hex");
}

export function generatePasswordResetToken() {
  return crypto.randomBytes(TOKEN_BYTES).toString("base64url");
}

function isPlausibleToken(token) {
  return (
    typeof token === "string" &&
    token.length >= 20 &&
    token.length <= MAX_TOKEN_LENGTH &&
    /^[A-Za-z0-9_-]+$/.test(token)
  );
}

/** Drops every unused reset link of the user. */
export async function invalidatePasswordResetTokens(userId, { session = null } = {}) {
  const filter = { user: userId, usedAt: null };
  if (session) await PasswordResetToken.deleteMany(filter, { session });
  else await PasswordResetToken.deleteMany(filter);
}

/**
 * Issues a new single-use reset token for the user; earlier unused tokens stop
 * working. Returns the raw token (only ever sent by e-mail).
 */
export async function createPasswordResetToken(user, { ip = "", now = new Date() } = {}) {
  await invalidatePasswordResetTokens(user._id);
  const token = generatePasswordResetToken();
  await PasswordResetToken.create({
    user: user._id,
    tokenHash: hashPasswordResetToken(token),
    expiresAt: new Date(now.getTime() + PASSWORD_RESET_TTL_MS),
    requestIp: String(ip || ""),
  });
  return token;
}

/** Finds an unused, unexpired token without consuming it. */
export async function findActivePasswordResetToken(token, { now = new Date() } = {}) {
  if (!isPlausibleToken(token)) return null;
  return PasswordResetToken.findOne({
    tokenHash: hashPasswordResetToken(token),
    usedAt: null,
    expiresAt: { $gt: now },
  });
}

/** Atomically marks the token used; null if it was used or expired meanwhile. */
export async function consumePasswordResetToken(
  tokenId,
  { now = new Date(), session = null } = {}
) {
  return PasswordResetToken.findOneAndUpdate(
    { _id: tokenId, usedAt: null, expiresAt: { $gt: now } },
    { $set: { usedAt: now } },
    session ? { new: true, session } : { new: true }
  );
}

/**
 * Makes a consumed token usable again. Only for the no-transaction fallback,
 * when the password could not be saved after the token was consumed.
 */
export async function releasePasswordResetToken(tokenId) {
  return PasswordResetToken.updateOne({ _id: tokenId }, { $set: { usedAt: null } });
}
