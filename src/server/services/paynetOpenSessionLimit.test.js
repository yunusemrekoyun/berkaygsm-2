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

  it("scopes a guest e-mail to the caller's IP bucket", () => {
    expect(sessionOwnerFilter({ guestEmail: "a@b.com", ip: "1.2.3.4" })).toEqual({
      user: null,
      "customer.email": "a@b.com",
      ipBucket: "1.2.3.4",
    });
    expect(sessionOwnerFilter({ userId: "u1", ip: "1.2.3.4" })).toEqual({ user: "u1" });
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

  it("counts sessions waiting for verification against both caps", async () => {
    const { matches } = await import("../testing/memoryModel.js");
    const sessions = [
      ...Array.from({ length: 5 }, () => ({
        user: "u1",
        order: null,
        status: "callback_received",
        expiresAt: new Date(now.getTime() - 60_000),
        stockReservation: { state: "reserved" },
        ipBucket: "1.2.3.4",
        createdAt: new Date(now.getTime() - 60_000),
      })),
      // Released or finished sessions do not count.
      { user: "u1", order: null, status: "callback_received", stockReservation: { state: "released" }, ipBucket: "1.2.3.4", createdAt: now },
      { user: "u1", order: null, status: "expired", expiresAt: now, ipBucket: "1.2.3.4", createdAt: now },
    ];
    const Model = model((filter) => sessions.filter((doc) => matches(doc, filter)).length);
    await expect(
      assertOpenSessionCapacity({ Model, now, userId: "u1", ip: "1.2.3.4", env: {} })
    ).rejects.toMatchObject({ status: 429, openSessionLimit: "customer" });
    await expect(
      assertOpenSessionCapacity({
        Model,
        now,
        userId: "u2",
        ip: "1.2.3.4",
        env: { PAYNET_MAX_OPEN_SESSIONS_PER_IP: "5" },
      })
    ).rejects.toMatchObject({ status: 429, openSessionLimit: "ip" });
  });

  it("counts unconfirmed parked sessions that still hold stock", async () => {
    const { matches } = await import("../testing/memoryModel.js");
    const parked = (extra = {}) => ({
      user: null,
      customer: { email: "g@x.com" },
      order: null,
      status: "manual_review",
      stockReservation: { state: "reserved" },
      verification: { paidAmount: null },
      ipBucket: "1.2.3.4",
      createdAt: now,
      ...extra,
    });
    const sessions = [
      ...Array.from({ length: 4 }, () => parked()),
      // Paynet confirmed an amount, released stock, or orphan: not counted.
      parked({ verification: { paidAmount: 100 } }),
      parked({ stockReservation: { state: "released" } }),
      parked({ orphan: true }),
    ];
    const Model = model((filter) => sessions.filter((doc) => matches(doc, filter)).length);
    await expect(
      assertOpenSessionCapacity({ Model, now, guestEmail: "g@x.com", ip: "1.2.3.4", env: {} })
    ).resolves.toBeUndefined();
    sessions.push(parked({ verification: undefined }));
    await expect(
      assertOpenSessionCapacity({ Model, now, guestEmail: "g@x.com", ip: "1.2.3.4", env: {} })
    ).rejects.toMatchObject({ status: 429, openSessionLimit: "customer" });
  });

  it("does not let sessions from another IP block a guest's e-mail", async () => {
    const { matches } = await import("../testing/memoryModel.js");
    const sessions = Array.from({ length: 5 }, () => ({
      user: null,
      customer: { email: "victim@example.com" },
      order: null,
      status: "pending",
      expiresAt: new Date(now.getTime() + 60_000),
      ipBucket: "198.51.100.1",
      createdAt: now,
    }));
    const Model = model((filter) => sessions.filter((doc) => matches(doc, filter)).length);
    await expect(
      assertOpenSessionCapacity({ Model, now, guestEmail: "victim@example.com", ip: "203.0.113.7", env: {} })
    ).resolves.toBeUndefined();
    await expect(
      assertOpenSessionCapacity({ Model, now, guestEmail: "victim@example.com", ip: "198.51.100.1", env: {} })
    ).rejects.toMatchObject({ status: 429, openSessionLimit: "customer" });
  });

  it("limits the IP only for recent bursts, keyed by IPv6 /64", async () => {
    const Model = model((filter) => (filter.ipBucket ? 9 : 0));
    await assertOpenSessionCapacity({ Model, now, userId: "u1", ip: "2a02:ff0:1:2::9", env: {} });
    const ipFilter = Model.countDocuments.mock.calls[1][0];
    expect(ipFilter.ipBucket).toBe("2a02:0ff0:0001:0002::/64");
    expect(ipFilter.createdAt.$gt.getTime()).toBe(now.getTime() - IP_BURST_WINDOW_MS);
    expect(ipFilter.$or[0].status).toBe("pending");

    const Busy = model((filter) => (filter.ipBucket ? 10 : 0));
    await expect(
      assertOpenSessionCapacity({ Model: Busy, now, userId: "u1", ip: "2a02:ff0:1:2::1", env: {} })
    ).rejects.toMatchObject({ status: 429, openSessionLimit: "ip" });
  });
});
