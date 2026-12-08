import { describe, expect, it, vi } from "vitest";
import {
  assertOpenSessionCapacity,
  IP_BURST_WINDOW_MS,
  openSessionLimits,
  sessionOwnerFilter,
} from "./paynetOpenSessionLimit.js";

function model(counts) {
  return { countDocuments: vi.fn(async (filter) => counts(filter)) };
}

const now = new Date("2026-12-08T10:00:00Z");

describe("openSessionLimits", () => {
  it("defaults to 5 per customer and 10 per IP", () => {
    expect(openSessionLimits({})).toEqual({ perCustomer: 5, perIp: 10 });
  });

  it("reads overrides and ignores invalid values", () => {
    expect(
      openSessionLimits({
        PAYNET_MAX_OPEN_SESSIONS_PER_CUSTOMER: "2",
        PAYNET_MAX_OPEN_SESSIONS_PER_IP: "abc",
      })
    ).toEqual({ perCustomer: 2, perIp: 10 });
  });
});

describe("sessionOwnerFilter", () => {
  it("uses the account for signed-in users and the e-mail for guests", () => {
    expect(sessionOwnerFilter({ userId: "u1", guestEmail: "x@y.z" })).toEqual({ user: "u1" });
    expect(sessionOwnerFilter({ guestEmail: " A@B.com " })).toEqual({
      user: null,
      "customer.email": "a@b.com",
    });
    expect(sessionOwnerFilter({})).toBeNull();
  });
});

describe("assertOpenSessionCapacity", () => {
  it("lets a customer who already has a few open sessions continue", async () => {
    const Model = model(() => 4);
    await expect(
      assertOpenSessionCapacity({ Model, now, userId: "u1", ip: "1.2.3.4", env: {} })
    ).resolves.toBeUndefined();
  });

  it("blocks a customer with too many open sessions", async () => {
    const Model = model((filter) => (filter.user === "u1" ? 5 : 0));
    await expect(
      assertOpenSessionCapacity({ Model, now, userId: "u1", ip: "1.2.3.4", env: {} })
    ).rejects.toMatchObject({ status: 429, openSessionLimit: "customer" });
  });

  it("counts guest sessions by e-mail", async () => {
    const Model = model((filter) => (filter["customer.email"] === "g@x.com" ? 5 : 0));
    await expect(
      assertOpenSessionCapacity({ Model, now, guestEmail: "G@x.com", env: {} })
    ).rejects.toMatchObject({ status: 429 });
  });

  it("limits the IP only for recent bursts, keyed by IPv6 /64", async () => {
    const Model = model((filter) => (filter.ipBucket ? 9 : 0));
    await assertOpenSessionCapacity({ Model, now, userId: "u1", ip: "2a02:ff0:1:2::9", env: {} });
    const ipFilter = Model.countDocuments.mock.calls[1][0];
    expect(ipFilter.ipBucket).toBe("2a02:0ff0:0001:0002::/64");
    expect(ipFilter.createdAt.$gt.getTime()).toBe(now.getTime() - IP_BURST_WINDOW_MS);
    expect(ipFilter.status).toBe("pending");

    const Busy = model((filter) => (filter.ipBucket ? 10 : 0));
    await expect(
      assertOpenSessionCapacity({ Model: Busy, now, userId: "u1", ip: "2a02:ff0:1:2::1", env: {} })
    ).rejects.toMatchObject({ status: 429, openSessionLimit: "ip" });
  });
});
