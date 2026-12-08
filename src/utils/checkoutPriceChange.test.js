import { describe, expect, it, vi } from "vitest";

import { refreshCartAfterPriceChange } from "./checkoutPriceChange.js";

function makeCart(overrides = {}) {
  return {
    refreshPrices: vi.fn().mockResolvedValue(undefined),
    applyCoupon: vi.fn().mockResolvedValue({ code: "X" }),
    clearCoupon: vi.fn(),
    ...overrides,
  };
}

describe("refreshCartAfterPriceChange", () => {
  it("refreshes prices and re-applies the signed-in customer's coupon", async () => {
    const cart = makeCart();
    await refreshCartAfterPriceChange({ cart, coupon: { code: "X" }, isAuthenticated: true });
    expect(cart.refreshPrices).toHaveBeenCalledTimes(1);
    expect(cart.applyCoupon).toHaveBeenCalledWith("X");
    expect(cart.refreshPrices.mock.invocationCallOrder[0]).toBeLessThan(
      cart.applyCoupon.mock.invocationCallOrder[0]
    );
    expect(cart.clearCoupon).not.toHaveBeenCalled();
  });

  it("removes a coupon that no longer applies", async () => {
    const cart = makeCart({ applyCoupon: vi.fn().mockRejectedValue(new Error("Kupon geçersiz")) });
    await refreshCartAfterPriceChange({ cart, coupon: { code: "X" }, isAuthenticated: true });
    expect(cart.clearCoupon).toHaveBeenCalledTimes(1);
  });

  it("drops a guest's leftover coupon without re-applying it", async () => {
    const cart = makeCart();
    await refreshCartAfterPriceChange({ cart, coupon: { code: "X" }, isAuthenticated: false });
    expect(cart.clearCoupon).toHaveBeenCalledTimes(1);
    expect(cart.applyCoupon).not.toHaveBeenCalled();
    expect(cart.refreshPrices).toHaveBeenCalledTimes(1);
  });

  it("does not touch coupons when none is applied and survives a failed refresh", async () => {
    const cart = makeCart({ refreshPrices: vi.fn().mockRejectedValue(new Error("ağ")) });
    await expect(
      refreshCartAfterPriceChange({ cart, coupon: null, isAuthenticated: true })
    ).resolves.toBeUndefined();
    expect(cart.applyCoupon).not.toHaveBeenCalled();
    expect(cart.clearCoupon).not.toHaveBeenCalled();
  });
});
