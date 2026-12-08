import { describe, expect, it, vi } from "vitest";

const bucket = vi.hoisted(() => ({
  findOneAndUpdate: vi.fn(() => ({ lean: () => Promise.reject(new Error("no db")) })),
  findOne: vi.fn(() => ({ lean: () => Promise.reject(new Error("no db")) })),
  deleteOne: vi.fn(() => Promise.resolve()),
}));
vi.mock("./models/RateLimitBucket.js", () => ({ default: bucket }));
vi.mock("./utils/logger.js", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("./services/alertService.js", () => ({ notifyAlert: vi.fn() }));

const {
  ACCOUNT_PASSWORD_BLOCK_MESSAGE,
  buildAccountPasswordBlockMessage,
  accountPasswordGuard,
  createAttemptLimiter,
  rateLimit,
} = await import("./rateLimiters.js");

describe("accountPasswordGuard", () => {
  it("blocks only the guessing IP, not the account owner elsewhere", async () => {
    for (let i = 0; i < 10; i += 1) await accountPasswordGuard.hit("owner@example.com", "198.51.100.9");
    expect(await accountPasswordGuard.isBlocked("owner@example.com", "198.51.100.9")).toBe(true);
    expect(await accountPasswordGuard.isBlocked("owner@example.com", "203.0.113.5")).toBe(false);
  });

  it("counts every address of one IPv6 /64 as the same client", async () => {
    for (let i = 1; i <= 10; i += 1) {
      await accountPasswordGuard.hit("v6owner@example.com", `2001:db8:1:2::${i.toString(16)}`);
    }
    expect(await accountPasswordGuard.isBlocked("v6owner@example.com", "2001:db8:1:2::ff")).toBe(true);
    // The account-wide counter is far from its limit, so the owner can still log in.
    expect(await accountPasswordGuard.isBlocked("v6owner@example.com", "2001:db8:9:9::1")).toBe(false);
  });

  it("still blocks an account guessed from many IPs, but not a clean client", async () => {
    for (let i = 0; i < 101; i += 1) await accountPasswordGuard.hit("spread@example.com", `10.0.${i}.1`);
    // Every guessing IP is out once the account-wide cap is reached ...
    expect(await accountPasswordGuard.isBlocked("spread@example.com", "10.0.5.1")).toBe(true);
    // ... while the owner on a clean IP can still try the right password.
    expect(await accountPasswordGuard.isBlocked("spread@example.com", "203.0.113.5")).toBe(false);
    // A new IP gets exactly one try.
    await accountPasswordGuard.hit("spread@example.com", "203.0.113.5");
    expect(await accountPasswordGuard.isBlocked("spread@example.com", "203.0.113.5")).toBe(true);
    await accountPasswordGuard.reset("spread@example.com", "203.0.113.5");
    expect(await accountPasswordGuard.isBlocked("spread@example.com", "203.0.113.5")).toBe(false);
  });

  it("blocks every client once the hard account-wide ceiling is reached", async () => {
    // Soft cap 100, hard ceiling 300: one failure each from 300 distinct IPs.
    for (let i = 0; i < 300; i += 1) {
      await accountPasswordGuard.hit("ceiling@example.com", `10.2.${i >> 8}.${i & 255}`);
    }
    expect(await accountPasswordGuard.isBlocked("ceiling@example.com", "203.0.113.77")).toBe(true);
    expect(await accountPasswordGuard.isBlocked("ceiling@example.com", "2001:db8:77::1")).toBe(true);
  });

  it("still gives a clean client one try between the soft cap and the hard ceiling", async () => {
    for (let i = 0; i < 299; i += 1) {
      await accountPasswordGuard.hit("below@example.com", `10.3.${i >> 8}.${i & 255}`);
    }
    expect(await accountPasswordGuard.isBlocked("below@example.com", "203.0.113.78")).toBe(false);
    await accountPasswordGuard.hit("below@example.com", "203.0.113.78");
    expect(await accountPasswordGuard.isBlocked("below@example.com", "203.0.113.79")).toBe(true);
  });

  it("lets only one of several parallel tries from a new client through above the soft cap", async () => {
    for (let i = 0; i < 100; i += 1) await accountPasswordGuard.hit("burst@example.com", `10.4.${i}.1`);
    const attempts = await Promise.all(
      Array.from({ length: 5 }, () => accountPasswordGuard.begin("burst@example.com", "203.0.113.90"))
    );
    expect(attempts.filter((attempt) => !attempt.blocked)).toHaveLength(1);
    // The reserved try is not counted a second time when the password is wrong.
    const passed = attempts.find((attempt) => !attempt.blocked);
    await accountPasswordGuard.hit("burst@example.com", "203.0.113.90", passed);
    expect(await accountPasswordGuard.isBlocked("burst@example.com", "203.0.113.90")).toBe(true);
    expect(await accountPasswordGuard.isBlocked("burst@example.com", "203.0.113.91")).toBe(false);
  });

  it("does not let a parallel burst from many clients pass the hard ceiling", async () => {
    for (let i = 0; i < 298; i += 1) {
      await accountPasswordGuard.hit("burstcap@example.com", `10.5.${i >> 8}.${i & 255}`);
    }
    const attempts = await Promise.all(
      Array.from({ length: 6 }, (_, i) => accountPasswordGuard.begin("burstcap@example.com", `198.51.100.${i + 1}`))
    );
    expect(attempts.filter((attempt) => !attempt.blocked)).toHaveLength(2);
  });

  it("does not reserve anything below the soft cap", async () => {
    const attempt = await accountPasswordGuard.begin("calm@example.com", "203.0.113.92");
    expect(attempt).toEqual({ blocked: false, reserved: false });
  });

  it("alerts once when the account-wide cap is first exceeded", async () => {
    const { notifyAlert } = await import("./services/alertService.js");
    notifyAlert.mockClear();
    for (let i = 0; i < 103; i += 1) await accountPasswordGuard.hit("alerted@example.com", `10.1.${i}.1`);
    expect(notifyAlert).toHaveBeenCalledTimes(1);
    expect(notifyAlert.mock.calls[0][0].details.account).toBe("alerted@example.com");
  });
});

describe("account password block message", () => {
  it("names the configured window in minutes", () => {
    expect(ACCOUNT_PASSWORD_BLOCK_MESSAGE).toContain("15 dakika");
    expect(buildAccountPasswordBlockMessage(30 * 60 * 1000)).toContain("30 dakika");
    expect(buildAccountPasswordBlockMessage(20 * 1000)).toContain("1 dakika");
  });
});

describe("createAttemptLimiter", () => {
  it("blocks a key after max attempts and is case-insensitive", async () => {
    const limiter = createAttemptLimiter({ name: "t1", windowMs: 60_000, max: 3 });
    expect(await limiter.isBlocked("a@example.com")).toBe(false);
    for (let i = 0; i < 3; i += 1) await limiter.hit("A@example.com");
    expect(await limiter.isBlocked("a@example.com")).toBe(true);
    expect(await limiter.isBlocked("b@example.com")).toBe(false);
    expect((await limiter.hit("a@example.com")).blocked).toBe(true);
  });

  it("reset clears the window", async () => {
    const limiter = createAttemptLimiter({ name: "t2", windowMs: 60_000, max: 1 });
    await limiter.hit("x@example.com");
    expect(await limiter.isBlocked("x@example.com")).toBe(true);
    await limiter.reset("x@example.com");
    expect(await limiter.isBlocked("x@example.com")).toBe(false);
  });

  it("never stores the raw key", async () => {
    const limiter = createAttemptLimiter({ name: "t3", windowMs: 60_000, max: 5 });
    await limiter.hit("secret@example.com");
    const key = bucket.findOneAndUpdate.mock.calls.at(-1)[0].key;
    expect(key).toMatch(/^attempt:t3:[0-9a-f]{64}:\d+$/);
    expect(key).not.toContain("secret");
  });
});

describe("rateLimit keyPrefix", () => {
  it("keeps limiters on the same path apart", async () => {
    const a = rateLimit({ windowMs: 60_000, max: 1, keyPrefix: "a" });
    const b = rateLimit({ windowMs: 60_000, max: 1, keyPrefix: "b" });
    const req = { ip: "9.9.9.9", method: "POST", url: "http://x/api/auth/forgot-password" };
    const res = { status: vi.fn(() => res), json: vi.fn(() => res) };
    const next = vi.fn();
    await a(req, res, next);
    await b(req, res, next);
    expect(next).toHaveBeenCalledTimes(2);
    await a(req, res, next);
    expect(res.status).toHaveBeenCalledWith(429);
  });
});
