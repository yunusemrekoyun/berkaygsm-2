import { describe, expect, it } from "vitest";

import { shapeProduct } from "./productHelpers.js";

const doc = { _id: "6617f5b8f31ad8a471111111", name: "Kılıf", price: 100 };

describe("shapeProduct discount", () => {
  it("keeps the discount stacking flags so the cart prices like the server", () => {
    const shaped = shapeProduct(doc, {
      discount: {
        _id: "d1",
        name: "Kategori",
        percentage: 20,
        allowCouponStacking: false,
        allowStackedDiscountStacking: false,
      },
    });
    expect(shaped.discount).toMatchObject({
      percentage: 20,
      allowCouponStacking: false,
      allowStackedDiscountStacking: false,
    });
    expect(shaped.finalPrice).toBe(80);
  });

  it("defaults the stacking flags to true when the discount has none", () => {
    const shaped = shapeProduct(doc, { discount: { _id: "d2", name: "x", percentage: 10 } });
    expect(shaped.discount.allowCouponStacking).toBe(true);
    expect(shaped.discount.allowStackedDiscountStacking).toBe(true);
  });
});
