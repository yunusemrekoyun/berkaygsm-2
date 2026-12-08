import { describe, expect, it } from "vitest";
import {
  formatOrderItemsHtml,
  formatOrderItemsText,
  formatPricingTableHtml,
  formatPricingText,
  getCouponRow,
  getOrderStatusLabel,
} from "./orderSummary.js";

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

describe("order item lines", () => {
  // Stacked discount split to the kuruş: 3 x 99.90 - 20.98 = 278.72, while the
  // rounded unit price 92.91 x 3 would show 278.73.
  const item = {
    name: "Kılıf",
    qty: 3,
    unitPrice: 92.91,
    pricing: { baseUnitPrice: 99.9, stacked: { amount: 20.98 } },
  };

  it("uses the price record for the line total", () => {
    expect(formatOrderItemsText([item])).toContain("278,72");
    expect(formatOrderItemsText([item])).not.toContain("278,73");
    expect(formatOrderItemsHtml([item])).toContain("278,72");
  });

  it("falls back to unit price x qty without a price record", () => {
    expect(formatOrderItemsText([{ name: "Kablo", qty: 2, unitPrice: 50 }])).toContain("100,00");
  });
});

describe("getOrderStatusLabel", () => {
  it("shows the current order state even when the payment succeeded", () => {
    const paid = { status: "success" };
    expect(getOrderStatusLabel({ status: "shipped", payment: paid })).toBe("Kargoya verildi");
    expect(getOrderStatusLabel({ status: "completed", payment: paid })).toBe("Tamamlandı");
    expect(getOrderStatusLabel({ status: "cancelled", payment: paid })).toBe("İptal edildi");
    expect(getOrderStatusLabel({ status: "paid", payment: paid })).toBe("Ödeme alındı");
    expect(getOrderStatusLabel({ status: "pending", payment: paid })).toBe("Ödeme alındı");
    expect(getOrderStatusLabel({ status: "pending" })).toBe("Onay bekleniyor");
  });
});
