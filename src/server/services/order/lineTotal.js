// Pure helpers (no server imports): also bundled into client pages via
// src/server/legal/documents.js.

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Line total rebuilt from the price record kept at order time. Discounts are
 * split across lines to the kuruş, so rounded unitPrice x qty can differ from
 * the subtotal by a kuruş. Returns undefined when there is no record.
 */
export function lineTotalFromPricing(item) {
  const pricing = item?.pricing;
  if (!pricing || pricing.baseUnitPrice == null) return undefined;
  const base = Number(pricing.baseUnitPrice);
  if (!Number.isFinite(base)) return undefined;
  const qty = Math.max(1, Math.round(num(item?.qty) || 1));
  const amount =
    base * qty - num(pricing.standard?.amount) - num(pricing.stacked?.amount);
  return Math.round(amount * 100) / 100;
}

/** Line total for display: the price record, else unitPrice x qty. */
export function orderLineTotal(item) {
  const fromPricing = lineTotalFromPricing(item);
  if (fromPricing !== undefined) return fromPricing;
  return num(item?.unitPrice) * (num(item?.qty) || 1);
}
