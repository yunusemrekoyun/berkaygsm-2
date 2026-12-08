import jwt from "jsonwebtoken";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ findById: vi.fn() }));
vi.mock("../models/User.js", () => ({ default: { findById: mocks.findById } }));

const { requireAuth, optionalAuth, rejectFailedOptionalAuth } = await import("./auth.js");

function createRes() {
  const res = {};
  res.status = vi.fn(() => res);
  res.json = vi.fn(() => res);
  return res;
}

function userWith(sessionsRevokedAt) {
  mocks.findById.mockReturnValue({
    select: async () => ({ _id: "u1", role: "user", isDeleted: false, sessionsRevokedAt }),
  });
}

beforeAll(() => {
  process.env.JWT_ACCESS_SECRET = "test-access";
});
afterEach(() => vi.clearAllMocks());

describe("requireAuth session revocation", () => {
  it("rejects an access token issued before the sessions were revoked", async () => {
    const iat = Math.floor(Date.now() / 1000) - 60;
    const token = jwt.sign({ sub: "u1", iat }, "test-access");
    userWith(new Date());
    const res = createRes();
    const next = vi.fn();
    await requireAuth({ headers: { authorization: `Bearer ${token}` } }, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(401);
  });

  it("accepts tokens issued after the revocation", async () => {
    const token = jwt.sign({ sub: "u1" }, "test-access");
    userWith(new Date(Date.now() - 120_000));
    const res = createRes();
    const next = vi.fn();
    await requireAuth({ headers: { authorization: `Bearer ${token}` } }, res, next);
    expect(next).toHaveBeenCalled();
  });
});

describe("optionalAuth", () => {
  it("continues anonymously but records an expired token", async () => {
    const token = jwt.sign(
      { sub: "u1", role: "admin", exp: Math.floor(Date.now() / 1000) - 10 },
      "test-access"
    );
    const req = { headers: { authorization: `Bearer ${token}` } };
    const next = vi.fn();
    await optionalAuth(req, createRes(), next);
    expect(next).toHaveBeenCalled();
    expect(req.userId).toBeUndefined();
    expect(req.authError).toMatchObject({ status: 401 });

    const res = createRes();
    expect(rejectFailedOptionalAuth(req, res, true)).toBe(true);
    expect(res.status).toHaveBeenCalledWith(401);
    expect(rejectFailedOptionalAuth(req, createRes(), false)).toBe(false);
  });

  it("treats a made-up token like no token", async () => {
    const req = { headers: { authorization: "Bearer x" } };
    const next = vi.fn();
    await optionalAuth(req, createRes(), next);
    expect(next).toHaveBeenCalled();
    expect(req.authError).toBeUndefined();
    expect(rejectFailedOptionalAuth(req, createRes(), true)).toBe(false);
  });

  it("treats an expired customer token like no token", async () => {
    const token = jwt.sign(
      { sub: "u1", role: "user", exp: Math.floor(Date.now() / 1000) - 10 },
      "test-access"
    );
    const req = { headers: { authorization: `Bearer ${token}` } };
    await optionalAuth(req, createRes(), vi.fn());
    expect(req.authError).toBeUndefined();
  });

  it("ignores an admin role in a token signed with another key", async () => {
    const token = jwt.sign({ sub: "u1", role: "admin" }, "other-key");
    const req = { headers: { authorization: `Bearer ${token}` } };
    await optionalAuth(req, createRes(), vi.fn());
    expect(req.authError).toBeUndefined();
  });

  it("sets no auth error without an Authorization header", async () => {
    const req = { headers: {} };
    await optionalAuth(req, createRes(), vi.fn());
    expect(req.authError).toBeUndefined();
    expect(rejectFailedOptionalAuth(req, createRes(), true)).toBe(false);
  });
});
