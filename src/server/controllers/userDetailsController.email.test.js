import bcrypt from "bcryptjs";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findOne: vi.fn(),
  invalidatePasswordResetTokens: vi.fn(),
  sendEmailChangedEmail: vi.fn(),
}));

vi.mock("../models/User.js", () => ({ default: { findOne: mocks.findOne } }));
vi.mock("../models/RateLimitBucket.js", () => ({
  default: {
    findOneAndUpdate: () => ({ lean: () => Promise.reject(new Error("no db")) }),
    findOne: () => ({ lean: () => Promise.reject(new Error("no db")) }),
    deleteOne: () => Promise.reject(new Error("no db")),
  },
}));
vi.mock("../services/alertService.js", () => ({ notifyAlert: vi.fn() }));
vi.mock("../services/passwordResetService.js", () => ({
  invalidatePasswordResetTokens: mocks.invalidatePasswordResetTokens,
}));
vi.mock("../services/mail/passwordReset.js", () => ({
  sendEmailChangedEmail: mocks.sendEmailChangedEmail,
}));

const { notifyEmailChanged, resolveEmailChange } = await import(
  "./userDetailsController.js"
);

let passwordHash;
beforeAll(async () => {
  passwordHash = await bcrypt.hash("Sifre.123", 4);
});
afterEach(() => vi.clearAllMocks());

const user = (email = "ayla@example.com") => ({ _id: "u1", email, passwordHash });
const noDuplicate = () =>
  mocks.findOne.mockReturnValue({ select: () => ({ lean: async () => null }) });

describe("resolveEmailChange", () => {
  it("is a no-op when the address does not really change", async () => {
    expect(await resolveEmailChange(user(), { email: " AYLA@example.com " })).toEqual({});
    expect(await resolveEmailChange(user(), {})).toEqual({});
  });

  it("requires the current password", async () => {
    const result = await resolveEmailChange(user(), { email: "yeni@example.com" });
    expect(result.status).toBe(400);
    expect(result.error.code).toBe("CURRENT_PASSWORD_REQUIRED");
  });

  it("rejects a wrong current password", async () => {
    const result = await resolveEmailChange(user("wrong@example.com"), {
      email: "yeni@example.com",
      currentPassword: "Yanlis.1",
    });
    expect(result.status).toBe(400);
    expect(result.error.code).toBe("WRONG_PASSWORD");
  });

  it("rejects an address used by another account", async () => {
    mocks.findOne.mockReturnValue({ select: () => ({ lean: async () => ({ _id: "u2" }) }) });
    const result = await resolveEmailChange(user(), {
      email: "Taken@Example.com",
      currentPassword: "Sifre.123",
    });
    expect(result.status).toBe(409);
    expect(mocks.findOne).toHaveBeenCalledWith({ email: "taken@example.com", _id: { $ne: "u1" } });
  });

  it("returns the normalised address when everything checks out", async () => {
    noDuplicate();
    const result = await resolveEmailChange(user(), {
      email: "  Yeni@Example.COM ",
      currentPassword: "Sifre.123",
    });
    expect(result).toEqual({ email: "yeni@example.com" });
  });

  it("rejects an invalid address", async () => {
    const result = await resolveEmailChange(user(), { email: "yeni@", currentPassword: "Sifre.123" });
    expect(result.status).toBe(400);
  });
});

describe("notifyEmailChanged", () => {
  it("drops pending reset links and tells the previous address", async () => {
    mocks.invalidatePasswordResetTokens.mockResolvedValue(undefined);
    mocks.sendEmailChangedEmail.mockResolvedValue({ ok: true });
    const changed = { _id: "u1", email: "yeni@example.com" };
    await notifyEmailChanged(changed, "eski@example.com");
    expect(mocks.invalidatePasswordResetTokens).toHaveBeenCalledWith("u1");
    expect(mocks.sendEmailChangedEmail).toHaveBeenCalledWith({
      user: changed,
      previousEmail: "eski@example.com",
      newEmail: "yeni@example.com",
    });
  });

  it("never throws when the mail or the database fails", async () => {
    mocks.invalidatePasswordResetTokens.mockRejectedValue(new Error("db down"));
    await expect(
      notifyEmailChanged({ _id: "u1", email: "yeni@example.com" }, "eski@example.com")
    ).resolves.toBeUndefined();
  });
});
