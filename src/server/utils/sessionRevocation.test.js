import { describe, expect, it } from "vitest";
import { isIssuedBeforeRevocation, revokeAllSessions } from "./sessionRevocation.js";
import { isValidAccountEmail, normalizeAccountEmail } from "./accountEmail.js";

describe("sessionRevocation", () => {
  it("drops every refresh session and stamps the revocation time", () => {
    const now = new Date("2026-12-08T10:00:00Z");
    const user = { refreshSessions: [{ sid: "a" }, { sid: "b" }], refreshToken: "legacy" };
    revokeAllSessions(user, now);
    expect(user).toEqual({ refreshSessions: [], refreshToken: null, sessionsRevokedAt: now });
  });

  it("rejects access tokens issued before the revocation second", () => {
    const revokedAt = new Date("2026-12-08T10:00:00.700Z");
    const second = Math.floor(revokedAt.getTime() / 1000);
    expect(isIssuedBeforeRevocation({ iat: second - 1 }, revokedAt)).toBe(true);
    expect(isIssuedBeforeRevocation({ iat: second }, revokedAt)).toBe(false);
    expect(isIssuedBeforeRevocation({ iat: second + 5 }, revokedAt)).toBe(false);
    expect(isIssuedBeforeRevocation({}, revokedAt)).toBe(true);
    expect(isIssuedBeforeRevocation({ iat: 1 }, null)).toBe(false);
  });
});

describe("accountEmail", () => {
  it("normalises and validates addresses", () => {
    expect(normalizeAccountEmail("  Ayla@Example.COM ")).toBe("ayla@example.com");
    expect(normalizeAccountEmail({ $ne: null })).toBe("");
    expect(isValidAccountEmail("ayla@example.com")).toBe(true);
    expect(isValidAccountEmail("ayla@example")).toBe(false);
    expect(isValidAccountEmail("")).toBe(false);
  });
});
