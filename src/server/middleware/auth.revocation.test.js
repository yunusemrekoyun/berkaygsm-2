import jwt from "jsonwebtoken";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ findById: vi.fn() }));
vi.mock("../models/User.js", () => ({ default: { findById: mocks.findById } }));

const { requireAuth } = await import("./auth.js");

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
