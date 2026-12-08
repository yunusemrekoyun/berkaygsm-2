import { describe, expect, it } from "vitest";
import { formatPricingTableHtml, formatPricingText, getCouponRow } from "./orderSummary.js";

const order = {
  subtotal: 389.9,
  shipping: 49.9,
  shippingName: "MNG Kargo",
  total: 369.8,
  pricing: { standardDiscountAmount: 50, stackedDiscountAmount: 19.3, couponDiscountAmount: 70 },
  coupon: { code: "YILBASI" },
};

function amounts(lines) {
  return lines
    .filter((line) => /: -?₺/.test(line))
    .map((line) => {
      const [, raw] = line.split(": ");
      const n = Number(raw.replace(/[^\d,-]/g, "").replace(",", "."));
      return n;
    });
}

describe("order mail pricing summary", () => {
  it("deducts only the coupon, since campaign discounts are already in the subtotal", () => {
    const lines = formatPricingText(order);
    expect(lines.join("\n")).not.toMatch(/Kampanya indirimi:|Ek kampanya indirimi:/);
    expect(lines.join("\n")).toContain("Kupon indirimi (YILBASI): -");
    const [subtotal, shipping, coupon, total] = amounts(lines);
    expect(Math.round((subtotal + shipping + coupon) * 100) / 100).toBe(total);
    expect(lines.at(-1)).toBe("Kampanya indirimleri ürün fiyatlarına yansıtılmıştır.");
  });

  it("shows no deduction row without a coupon and falls back to discountAmount", () => {
    expect(getCouponRow({ pricing: {} })).toBeNull();
    expect(getCouponRow({ discountAmount: 25 })).toEqual({ label: "Kupon indirimi", amount: -25 });
    const html = formatPricingTableHtml({ subtotal: 100, shipping: 0, total: 100 });
    expect(html).not.toContain("indirimi");
  });
});
