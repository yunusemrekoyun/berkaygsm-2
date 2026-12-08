import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./models/RateLimitBucket.js", () => ({
  default: { findOneAndUpdate: vi.fn() },
}));
const warn = vi.fn();
vi.mock("./utils/logger.js", () => ({ logger: { warn, error: vi.fn(), info: vi.fn() } }));
vi.mock("./services/alertService.js", () => ({ notifyAlert: vi.fn() }));

const { rateLimit, resetUnresolvedIpWarning, UNRESOLVED_IP_MAX_MULTIPLIER } = await import("./rateLimiters.js");

function makeRes() {
  return {
    statusCode: 200,
    payload: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.payload = payload;
      return this;
    },
  };
}

describe("rateLimit", () => {
  beforeEach(() => {
    warn.mockClear();
    resetUnresolvedIpWarning();
  });

  it("limits per client ip, not globally", async () => {
    const limiter = rateLimit({ windowMs: 60_000, max: 2 });
    const run = async (ip) => {
      const res = makeRes();
      const next = vi.fn();
      await limiter({ ip, method: "POST", url: "http://x/api/auth/login" }, res, next);
      return { res, next };
    };
    await run("1.1.1.1");
    await run("1.1.1.1");
    const blocked = await run("1.1.1.1");
    expect(blocked.res.statusCode).toBe(429);
    expect(blocked.next).not.toHaveBeenCalled();

    const other = await run("2.2.2.2");
    expect(other.next).toHaveBeenCalled();
  });

  it("with a routeKey, counts every path of the route in one bucket per client", async () => {
    const limiter = rateLimit({ windowMs: 60_000, max: 2, routeKey: "orders/track-test" });
    const run = async (ip, number) => {
      const res = makeRes();
      const next = vi.fn();
      await limiter({ ip, method: "GET", url: `http://x/api/orders/track/${number}` }, res, next);
      return { res, next };
    };
    await run("3.3.3.3", "AYY-1");
    await run("3.3.3.3", "AYY-2");
    const blocked = await run("3.3.3.3", "AYY-3");
    expect(blocked.res.statusCode).toBe(429);
    expect((await run("4.4.4.4", "AYY-4")).next).toHaveBeenCalled();
  });

  it("uses a shared fallback bucket with a multiplied limit when the ip is unresolved", async () => {
    const limiter = rateLimit({ windowMs: 60_000, max: 1 });
    const allowed = UNRESOLVED_IP_MAX_MULTIPLIER;
    for (let i = 0; i < allowed; i += 1) {
      const res = makeRes();
      const next = vi.fn();
      await limiter({ ip: "", method: "POST", url: "http://x/api/fallback" }, res, next);
      expect(next).toHaveBeenCalled();
    }
    const res = makeRes();
    const next = vi.fn();
    await limiter({ ip: "", method: "POST", url: "http://x/api/fallback" }, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(429);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("shares one budget across addresses of the same IPv6 /64", async () => {
    const limiter = rateLimit({ windowMs: 60_000, max: 2 });
    const run = async (ip) => {
      const res = makeRes();
      const next = vi.fn();
      await limiter({ ip, method: "POST", url: "http://x/api/v6" }, res, next);
      return { res, next };
    };
    await run("2a02:ff0:1:2::1");
    await run("2a02:ff0:1:2::2");
    const blocked = await run("2a02:ff0:1:2:aaaa::3");
    expect(blocked.res.statusCode).toBe(429);
    const otherPrefix = await run("2a02:ff0:1:3::1");
    expect(otherPrefix.next).toHaveBeenCalled();
  });
});
