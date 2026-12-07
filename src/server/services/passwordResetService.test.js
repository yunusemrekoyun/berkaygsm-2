import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  deleteMany: vi.fn(),
  create: vi.fn(),
  findOne: vi.fn(),
  findOneAndUpdate: vi.fn(),
  updateOne: vi.fn(),
}));

vi.mock("../models/PasswordResetToken.js", () => ({ default: mocks }));

const {
  PASSWORD_RESET_TTL_MS,
  consumePasswordResetToken,
  createPasswordResetToken,
  findActivePasswordResetToken,
  hashPasswordResetToken,
  releasePasswordResetToken,
} = await import("./passwordResetService.js");

afterEach(() => vi.clearAllMocks());

describe("passwordResetService", () => {
  it("stores only the hash of a random 32-byte token and drops older tokens", async () => {
    const now = new Date("2026-12-08T10:00:00Z");
    const token = await createPasswordResetToken({ _id: "u1" }, { ip: "1.2.3.4", now });

    expect(Buffer.from(token, "base64url")).toHaveLength(32);
    expect(mocks.deleteMany).toHaveBeenCalledWith({ user: "u1", usedAt: null });
    const stored = mocks.create.mock.calls[0][0];
    expect(stored.tokenHash).toBe(hashPasswordResetToken(token));
    expect(stored.tokenHash).not.toContain(token);
    expect(stored.expiresAt.getTime() - now.getTime()).toBe(PASSWORD_RESET_TTL_MS);
    expect(PASSWORD_RESET_TTL_MS).toBe(30 * 60 * 1000);
    expect(stored.requestIp).toBe("1.2.3.4");
  });

  it("looks tokens up by hash and only while unused and unexpired", async () => {
    const now = new Date();
    const token = "x".repeat(43);
    await findActivePasswordResetToken(token, { now });
    expect(mocks.findOne).toHaveBeenCalledWith({
      tokenHash: hashPasswordResetToken(token),
      usedAt: null,
      expiresAt: { $gt: now },
    });
  });

  it("ignores malformed tokens without touching the database", async () => {
    expect(await findActivePasswordResetToken("short")).toBeNull();
    expect(await findActivePasswordResetToken({ $ne: null })).toBeNull();
    expect(await findActivePasswordResetToken("bad token with spaces and more chars")).toBeNull();
    expect(mocks.findOne).not.toHaveBeenCalled();
  });

  it("consumes a token atomically", async () => {
    const now = new Date();
    await consumePasswordResetToken("t1", { now });
    expect(mocks.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: "t1", usedAt: null, expiresAt: { $gt: now } },
      { $set: { usedAt: now } },
      { new: true }
    );
  });

  it("passes the transaction session through", async () => {
    const now = new Date();
    const session = { id: "s1" };
    await consumePasswordResetToken("t1", { now, session });
    expect(mocks.findOneAndUpdate.mock.calls[0][2]).toEqual({ new: true, session });
  });

  it("can release a consumed token again", async () => {
    await releasePasswordResetToken("t1");
    expect(mocks.updateOne).toHaveBeenCalledWith({ _id: "t1" }, { $set: { usedAt: null } });
  });
});
