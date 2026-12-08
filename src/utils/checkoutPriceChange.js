/**
 * Brings the cart up to date after the server refused a payment with
 * PRICE_CHANGED: product, set, shipping and stacked discount prices are
 * reloaded, and the applied coupon is checked again against its current
 * settings (an admin may have changed its percentage, targets or minimum).
 * A coupon that no longer applies is removed; applyCoupon shows its message.
 */
export async function refreshCartAfterPriceChange({ cart, coupon, isAuthenticated }) {
  if (!cart) return;
  if (!isAuthenticated && coupon) cart.clearCoupon?.();
  await cart.refreshPrices?.().catch(() => null);
  if (isAuthenticated && coupon?.code && typeof cart.applyCoupon === "function") {
    try {
      await cart.applyCoupon(coupon.code);
    } catch {
      cart.clearCoupon?.();
    }
  }
}
