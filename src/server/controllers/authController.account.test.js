import bcrypt from "bcryptjs";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  userFindOne: vi.fn(),
  userFindById: vi.fn(),
  userCreate: vi.fn(),
  createPasswordResetToken: vi.fn(),
  findActivePasswordResetToken: vi.fn(),
  consumePasswordResetToken: vi.fn(),
  invalidatePasswordResetTokens: vi.fn(),
  sendPasswordResetEmail: vi.fn(),
  sendPasswordChangedEmail: vi.fn(),
}));

vi.mock("../models/User.js", () => ({
  default: {
    findOne: mocks.userFindOne,
    findById: mocks.userFindById,
    create: mocks.userCreate,
  },
}));
vi.mock("../models/UserDetails.js", () => ({ default: { create: vi.fn() } }));
vi.mock("../models/Terms.js", () => ({
  default: {
    findOne: () => ({
      select: () => ({ lean: async () => ({ updatedAt: new Date("2026-11-01T00:00:00Z") }) }),
    }),
  },
}));
vi.mock("../models/PrivacyPolicy.js", () => ({
  default: {
    findOne: () => ({
      select: () => ({ lean: async () => ({ updatedAt: new Date("2026-11-02T00:00:00Z") }) }),
    }),
  },
}));
// Persistent buckets fail -> limiters use their in-memory fallback.
vi.mock("../models/RateLimitBucket.js", () => ({
  default: {
    findOneAndUpdate: () => ({ lean: () => Promise.reject(new Error("no db")) }),
    findOne: () => ({ lean: () => Promise.reject(new Error("no db")) }),
    deleteOne: () => Promise.reject(new Error("no db")),
  },
}));
vi.mock("../utils/couponEngine.js", () => ({ issueAutoCouponsForNewUser: vi.fn() }));
vi.mock("../services/alertService.js", () => ({ notifyAlert: vi.fn() }));
vi.mock("../services/passwordResetService.js", () => ({
  PASSWORD_RESET_TTL_MS: 30 * 60 * 1000,
  createPasswordResetToken: mocks.createPasswordResetToken,
  findActivePasswordResetToken: mocks.findActivePasswordResetToken,
  consumePasswordResetToken: mocks.consumePasswordResetToken,
  invalidatePasswordResetTokens: mocks.invalidatePasswordResetTokens,
}));
vi.mock("../services/mail/passwordReset.js", () => ({
  buildPasswordResetUrl: (token) => `https://www.ceplife.com/reset-password?token=${token}`,
  sendPasswordResetEmail: mocks.sendPasswordResetEmail,
  sendPasswordChangedEmail: mocks.sendPasswordChangedEmail,
}));

const {
  FORGOT_PASSWORD_NEUTRAL_MESSAGE,
  REGISTRATION_CONSENT_REQUIRED_MESSAGE,
  RESET_LINK_INVALID_MESSAGE,
  changePassword,
  forgotPassword,
  login,
  register,
  resetPassword,
} = await import("./authController.js");

function createRes() {
  const res = { cookies: [], cleared: [] };
  res.status = vi.fn(() => res);
  res.json = vi.fn(() => res);
  res.cookie = vi.fn((name, value) => res.cookies.push({ name, value }));
  res.clearCookie = vi.fn((name) => res.cleared.push(name));
  return res;
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

let passwordHash;
let emailCounter = 0;
const uniqueEmail = (prefix) => `${prefix}-${(emailCounter += 1)}@example.com`;

function createUser(overrides = {}) {
  return {
    _id: "user-1",
    firstName: "Ayla",
    lastName: "Yılmaz",
    email: "ayla@example.com",
    role: "user",
    passwordHash,
    isDeleted: false,
    refreshSessions: [{ sid: "old", tokenHash: "x" }],
    refreshToken: null,
    save: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

beforeAll(async () => {
  passwordHash = await bcrypt.hash("Eski.Sifre1", 4);
  process.env.JWT_ACCESS_SECRET = "test-access";
  process.env.JWT_REFRESH_SECRET = "test-refresh";
  delete process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
  delete process.env.TURNSTILE_SECRET_KEY;
});

beforeEach(() => {
  mocks.createPasswordResetToken.mockResolvedValue("raw-token");
  mocks.sendPasswordResetEmail.mockResolvedValue({ ok: true });
  mocks.sendPasswordChangedEmail.mockResolvedValue({ ok: true });
  mocks.invalidatePasswordResetTokens.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("forgotPassword", () => {
  it("answers the same neutral message whether or not the e-mail exists", async () => {
    const known = uniqueEmail("known");
    const user = createUser({ email: known });
    mocks.userFindOne.mockResolvedValueOnce(user);
    const resKnown = createRes();
    await forgotPassword({ body: { email: known.toUpperCase() }, ip: "1.1.1.1" }, resKnown);

    mocks.userFindOne.mockResolvedValueOnce(null);
    const resUnknown = createRes();
    await forgotPassword({ body: { email: uniqueEmail("nobody") }, ip: "1.1.1.1" }, resUnknown);
    await flush();

    expect(resKnown.status).not.toHaveBeenCalled();
    expect(resUnknown.status).not.toHaveBeenCalled();
    expect(resKnown.json).toHaveBeenCalledWith({ ok: true, message: FORGOT_PASSWORD_NEUTRAL_MESSAGE });
    expect(resUnknown.json).toHaveBeenCalledWith({ ok: true, message: FORGOT_PASSWORD_NEUTRAL_MESSAGE });

    expect(mocks.userFindOne).toHaveBeenNthCalledWith(1, { email: known });
    expect(mocks.createPasswordResetToken).toHaveBeenCalledTimes(1);
    expect(mocks.sendPasswordResetEmail).toHaveBeenCalledTimes(1);
    expect(mocks.sendPasswordResetEmail.mock.calls[0][0]).toMatchObject({
      user,
      resetUrl: "https://www.ceplife.com/reset-password?token=raw-token",
      validMinutes: 30,
    });
  });

  it("does not send mail to deleted accounts", async () => {
    mocks.userFindOne.mockResolvedValueOnce(createUser({ isDeleted: true }));
    const res = createRes();
    await forgotPassword({ body: { email: uniqueEmail("deleted") } }, res);
    expect(res.json).toHaveBeenCalledWith({ ok: true, message: FORGOT_PASSWORD_NEUTRAL_MESSAGE });
    expect(mocks.createPasswordResetToken).not.toHaveBeenCalled();
  });

  it("stops sending after the per-address limit but keeps the same answer", async () => {
    const email = uniqueEmail("flood");
    mocks.userFindOne.mockResolvedValue(createUser({ email }));
    for (let i = 0; i < 5; i += 1) {
      const res = createRes();
      await forgotPassword({ body: { email } }, res);
      expect(res.json).toHaveBeenCalledWith({ ok: true, message: FORGOT_PASSWORD_NEUTRAL_MESSAGE });
    }
    expect(mocks.createPasswordResetToken).toHaveBeenCalledTimes(3);
  });

  it("rejects an invalid address", async () => {
    const res = createRes();
    await forgotPassword({ body: { email: "not-an-email" } }, res);
    expect(res.status).toHaveBeenCalledWith(400);
  });
});

describe("resetPassword", () => {
  it("sets the new password, consumes the token and revokes every session", async () => {
    const user = createUser({ email: uniqueEmail("reset") });
    mocks.findActivePasswordResetToken.mockResolvedValue({ _id: "t1", user: "user-1" });
    mocks.userFindById.mockResolvedValue(user);
    mocks.consumePasswordResetToken.mockResolvedValue({ _id: "t1" });
    const res = createRes();

    await resetPassword({ body: { token: "a".repeat(43), password: "Yeni.Sifre1" } }, res);

    expect(res.status).not.toHaveBeenCalled();
    expect(res.json.mock.calls[0][0]).toMatchObject({ ok: true });
    expect(mocks.consumePasswordResetToken).toHaveBeenCalledWith("t1");
    expect(await bcrypt.compare("Yeni.Sifre1", user.passwordHash)).toBe(true);
    expect(user.refreshSessions).toEqual([]);
    expect(user.sessionsRevokedAt).toBeInstanceOf(Date);
    expect(user.save).toHaveBeenCalled();
    expect(mocks.invalidatePasswordResetTokens).toHaveBeenCalledWith("user-1");
    expect(res.cleared).toContain("refreshToken");
  });

  it("refuses unknown, used or expired tokens", async () => {
    mocks.findActivePasswordResetToken.mockResolvedValue(null);
    const res = createRes();
    await resetPassword({ body: { token: "b".repeat(43), password: "Yeni.Sifre1" } }, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json.mock.calls[0][0].message).toBe(RESET_LINK_INVALID_MESSAGE);
  });

  it("refuses a token consumed by a parallel request", async () => {
    const user = createUser({ email: uniqueEmail("race") });
    mocks.findActivePasswordResetToken.mockResolvedValue({ _id: "t2", user: "user-1" });
    mocks.userFindById.mockResolvedValue(user);
    mocks.consumePasswordResetToken.mockResolvedValue(null);
    const res = createRes();
    await resetPassword({ body: { token: "c".repeat(43), password: "Yeni.Sifre1" } }, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(user.save).not.toHaveBeenCalled();
  });

  it("applies the registration password rules", async () => {
    const res = createRes();
    await resetPassword({ body: { token: "d".repeat(43), password: "kisa" } }, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(mocks.findActivePasswordResetToken).not.toHaveBeenCalled();
  });
});

describe("changePassword", () => {
  it("requires the current password", async () => {
    const user = createUser({ email: uniqueEmail("change-wrong") });
    mocks.userFindById.mockResolvedValue(user);
    const res = createRes();
    await changePassword(
      { userId: "user-1", body: { currentPassword: "Yanlis.1", newPassword: "Yeni.Sifre1" } },
      res
    );
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json.mock.calls[0][0].code).toBe("WRONG_PASSWORD");
    expect(user.save).not.toHaveBeenCalled();
  });

  it("changes the password, drops other sessions and keeps this one", async () => {
    const user = createUser({ email: uniqueEmail("change-ok") });
    mocks.userFindById.mockResolvedValue(user);
    const res = createRes();
    await changePassword(
      { userId: "user-1", body: { currentPassword: "Eski.Sifre1", newPassword: "Yeni.Sifre1" } },
      res
    );
    expect(res.status).not.toHaveBeenCalled();
    const payload = res.json.mock.calls[0][0];
    expect(payload.ok).toBe(true);
    expect(payload.accessToken).toEqual(expect.any(String));
    expect(await bcrypt.compare("Yeni.Sifre1", user.passwordHash)).toBe(true);
    expect(user.refreshSessions).toHaveLength(1);
    expect(user.refreshSessions[0].sid).not.toBe("old");
    expect(user.sessionsRevokedAt).toBeInstanceOf(Date);
    expect(res.cookies[0].name).toBe("refreshToken");
  });
});

describe("login e-mail limiter", () => {
  it("blocks an address after repeated failures, also for unknown addresses", async () => {
    const email = uniqueEmail("brute");
    mocks.userFindOne.mockResolvedValue(null);
    for (let i = 0; i < 10; i += 1) {
      const res = createRes();
      await login({ body: { email, password: "Yanlis.1" } }, res);
      expect(res.status).toHaveBeenCalledWith(401);
    }
    const blocked = createRes();
    await login({ body: { email: email.toUpperCase(), password: "Yanlis.1" } }, blocked);
    expect(blocked.status).toHaveBeenCalledWith(429);
    expect(blocked.json.mock.calls[0][0].code).toBe("LOGIN_TEMPORARILY_BLOCKED");
  });

  it("clears the failure count after a successful login", async () => {
    const email = uniqueEmail("ok");
    mocks.userFindOne.mockResolvedValue(createUser({ email }));
    for (let i = 0; i < 9; i += 1) {
      await login({ body: { email, password: "Yanlis.1" } }, createRes());
    }
    const success = createRes();
    await login({ body: { email, password: "Eski.Sifre1" } }, success);
    expect(success.status).not.toHaveBeenCalled();
    for (let i = 0; i < 9; i += 1) {
      const res = createRes();
      await login({ body: { email, password: "Yanlis.1" } }, res);
      expect(res.status).toHaveBeenCalledWith(401);
    }
  });
});

describe("register consents", () => {
  const baseBody = {
    firstName: "Ayla",
    lastName: "Yılmaz",
    password: "Yeni.Sifre1",
  };

  it("requires the terms and privacy notice acknowledgement", async () => {
    const res = createRes();
    await register({ body: { ...baseBody, email: uniqueEmail("reg") } }, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json.mock.calls[0][0].message).toBe(REGISTRATION_CONSENT_REQUIRED_MESSAGE);
    expect(mocks.userCreate).not.toHaveBeenCalled();
  });

  it("stores consent records with version, time and ip", async () => {
    mocks.userFindOne.mockResolvedValue(null);
    mocks.userCreate.mockImplementation(async (doc) => createUser({ ...doc, refreshSessions: [] }));
    const email = uniqueEmail("Reg-Ok");
    const res = createRes();
    await register(
      {
        ip: "2.2.2.2",
        headers: { "user-agent": "vitest" },
        body: {
          ...baseBody,
          email: ` ${email.toUpperCase()} `,
          termsAccepted: true,
          privacyNoticeAcknowledged: true,
          marketingConsent: false,
        },
      },
      res
    );
    expect(res.status).toHaveBeenCalledWith(201);
    const created = mocks.userCreate.mock.calls[0][0];
    expect(created.email).toBe(email.toLowerCase());
    expect(created.consents.map((c) => c.type)).toEqual(["terms", "privacy_notice"]);
    expect(created.consents[0]).toMatchObject({
      version: "2026-11-01T00:00:00.000Z",
      accepted: true,
      ip: "2.2.2.2",
    });
    expect(created.consents[1].version).toBe("2026-11-02T00:00:00.000Z");
  });

  it("records the optional marketing consent only when given", async () => {
    mocks.userFindOne.mockResolvedValue(null);
    mocks.userCreate.mockImplementation(async (doc) => createUser({ ...doc, refreshSessions: [] }));
    await register(
      {
        body: {
          ...baseBody,
          email: uniqueEmail("reg-mkt"),
          termsAccepted: true,
          privacyNoticeAcknowledged: true,
          marketingConsent: true,
        },
      },
      createRes()
    );
    const created = mocks.userCreate.mock.calls[0][0];
    expect(created.consents.map((c) => c.type)).toContain("marketing");
  });
});
