// Logging a user out everywhere: refresh sessions are dropped, and access
// tokens issued before `sessionsRevokedAt` are rejected by the auth middleware.

export function revokeAllSessions(user, now = new Date()) {
  if (!user) return;
  user.refreshSessions = [];
  user.refreshToken = null;
  user.sessionsRevokedAt = now;
}

export function isIssuedBeforeRevocation(payload, revokedAt) {
  if (!revokedAt) return false;
  const revokedMs = new Date(revokedAt).getTime();
  if (!Number.isFinite(revokedMs)) return false;
  const issuedAt = Number(payload?.iat);
  if (!Number.isFinite(issuedAt)) return true;
  // JWT iat has second precision; a token signed in the same second as the
  // revocation (the fresh session of a password change) stays valid.
  return issuedAt < Math.floor(revokedMs / 1000);
}
