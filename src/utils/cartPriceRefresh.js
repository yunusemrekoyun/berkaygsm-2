// Cart lines keep the price they had when they were added. These helpers bring
// them up to date with the current product and set prices, so the checkout
// summary and the contract show what the server will charge.

export function normalizeStoredDiscount(discount) {
  if (!discount || typeof discount !== "object") return null;
  const percentage = Number(discount.percentage || 0);
  if (!Number.isFinite(percentage) || percentage <= 0) return null;
  return {
    id: discount.id || discount._id || null,
    name: discount.name || "",
    percentage,
    allowCouponStacking: discount.allowCouponStacking !== false,
    allowStackedDiscountStacking:
      discount.allowStackedDiscountStacking !== false,
  };
}

function lineRef(item) {
  if (!item) return null;
  const ref =
    item.kind === "set"
      ? item.setId || item.id || item.ref
      : item.productId || item.id || item.ref;
  return ref ? String(ref) : null;
}

/** The product and set ids the cart needs fresh prices for. */
export function collectCartRefs(items = []) {
  const productIds = new Set();
  const setIds = new Set();
  for (const item of Array.isArray(items) ? items : []) {
    const ref = lineRef(item);
    if (!ref) continue;
    if (item.kind === "set") setIds.add(ref);
    else productIds.add(ref);
  }
  return { productIds: [...productIds], setIds: [...setIds] };
}

/**
 * Returns the cart lines with prices and discounts taken from `products` and
 * `sets` (Map of id -> current document). Lines whose document is missing are
 * left as they are; the server rejects them with its own message.
 */
export function applyFreshPrices(items = [], { products = new Map(), sets = new Map() } = {}) {
  return (Array.isArray(items) ? items : []).map((item) => {
    const ref = lineRef(item);
    const fresh = ref ? (item.kind === "set" ? sets : products).get(ref) : null;
    if (!fresh || typeof fresh !== "object") return item;
    const basePrice = Number(fresh.price ?? fresh.finalPrice);
    if (!Number.isFinite(basePrice) || basePrice < 0) return item;
    const finalPrice = Number(fresh.finalPrice ?? fresh.price);
    return {
      ...item,
      basePrice,
      originalPrice: basePrice,
      price: Number.isFinite(finalPrice) ? finalPrice : basePrice,
      discountMeta: normalizeStoredDiscount(fresh.discount),
    };
  });
}
