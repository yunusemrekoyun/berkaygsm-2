import { describe, expect, it } from "vitest";
import {
  computeCouponAvailability,
  shapeCoupon,
  shapeUserCoupon,
  sortUserCoupons,
} from "./couponView.js";
import { normalizePreviewItems } from "./couponPreviewService.js";

const NOW = new Date("2026-06-01T12:00:00Z");

function coupon(overrides = {}) {
  return {
    _id: "64b000000000000000000001",
    code: "YAZ",
    audience: "public",
    percentage: 10,
    active: true,
    maxUsesPerUser: 1,
    ...overrides,
  };
}

describe("computeCouponAvailability", () => {
  it("reports the first blocking reason", () => {
    expect(computeCouponAvailability({ coupon: null }).status).toBe("invalid");
    expect(
      computeCouponAvailability({ coupon: coupon({ active: false }), now: NOW }).status
    ).toBe("inactive");
    expect(
      computeCouponAvailability({
        coupon: coupon({ startsAt: "2026-07-01T00:00:00Z" }),
        now: NOW,
      }).status
    ).toBe("upcoming");
    expect(
      computeCouponAvailability({
        coupon: coupon({ endsAt: "2026-05-01T00:00:00Z" }),
        now: NOW,
      }).status
    ).toBe("expired");
    expect(
      computeCouponAvailability({ coupon: coupon(), userUses: 1, now: NOW })
    ).toEqual({ canUse: false, status: "used_up", reason: "perUserLimit" });
    expect(
      computeCouponAvailability({
        coupon: coupon({ maxTotalUses: 5, totalUses: 5 }),
        now: NOW,
      }).reason
    ).toBe("totalLimit");
    expect(computeCouponAvailability({ coupon: coupon(), now: NOW })).toEqual({
      canUse: true,
      status: "active",
      reason: null,
    });
  });
});

describe("shapeUserCoupon", () => {
  it("prefers the assignment code and marks personal coupons", () => {
    const shaped = shapeUserCoupon({
      coupon: coupon({ audience: "personal", code: undefined }),
      assignment: { _id: "a1", code: "KISISEL", uses: 0 },
      now: NOW,
    });
    expect(shaped).toMatchObject({
      id: "64b000000000000000000001:personal",
      code: "KISISEL",
      targetScope: "all",
      canUse: true,
      assignment: { id: "a1", source: "template_auto", uses: 0, active: true },
    });
  });
});

describe("shapeCoupon", () => {
  it("hides codes of personal coupons and fills stats", () => {
    const shaped = shapeCoupon(coupon({ audience: "personal" }), {
      assignmentTotal: 3,
      assignmentUsed: 1,
      redeemedUsers: 2,
    });
    expect(shaped.code).toBeNull();
    expect(shaped.assignmentStats).toEqual({ total: 3, used: 1 });
    expect(shaped.redemptionStats).toEqual({ users: 2 });
  });
});

describe("sortUserCoupons", () => {
  it("orders by status priority, then newest date", () => {
    const sorted = sortUserCoupons([
      { id: "expired", status: "expired" },
      { id: "old", status: "active", startsAt: "2026-01-01" },
      { id: "new", status: "active", startsAt: "2026-03-01" },
      { id: "other", status: "weird" },
    ]);
    expect(sorted.map((item) => item.id)).toEqual(["new", "old", "expired", "other"]);
  });
});

describe("normalizePreviewItems", () => {
  it("normalizes cart lines and falls back to the subtotal", () => {
    expect(
      normalizePreviewItems([
        { setId: "s1", quantity: 2, price: "10" },
        { productId: "p1" },
        { qty: 1 },
        null,
      ])
    ).toEqual([
      { kind: "set", ref: "s1", qty: 2, unitPrice: 10 },
      { kind: "product", ref: "p1", qty: 1, unitPrice: 0 },
    ]);
    expect(normalizePreviewItems([], 250)).toEqual([
      { kind: "product", ref: "preview-subtotal", qty: 1, unitPrice: 250 },
    ]);
  });
});
