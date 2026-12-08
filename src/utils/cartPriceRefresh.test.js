import { describe, expect, it } from "vitest";
import { applyFreshPrices, collectCartRefs } from "./cartPriceRefresh.js";

const productLine = {
  lineId: "p1|Siyah",
  id: "p1",
  productId: "p1",
  kind: "product",
  qty: 1,
  basePrice: 200,
  originalPrice: 200,
  price: 180,
  discountMeta: { id: "d1", name: "Kampanya", percentage: 10 },
  categoryIds: ["c1"],
};
const setLine = {
  lineId: "s1",
  id: "s1",
  setId: "s1",
  kind: "set",
  qty: 1,
  basePrice: 300,
  originalPrice: 300,
  price: 300,
  discountMeta: null,
};

describe("collectCartRefs", () => {
  it("splits product and set ids without duplicates", () => {
    expect(collectCartRefs([productLine, { ...productLine, lineId: "p1|Mavi" }, setLine])).toEqual({
      productIds: ["p1"],
      setIds: ["s1"],
    });
  });
});

describe("applyFreshPrices", () => {
  it("takes the current price and drops an ended campaign", () => {
    const [line] = applyFreshPrices([productLine], {
      products: new Map([["p1", { price: 250, finalPrice: 250, discount: null }]]),
    });
    expect(line).toMatchObject({
      lineId: "p1|Siyah",
      qty: 1,
      basePrice: 250,
      originalPrice: 250,
      price: 250,
      discountMeta: null,
      categoryIds: ["c1"],
    });
  });

  it("updates set lines from the set prices", () => {
    const [line] = applyFreshPrices([setLine], {
      sets: new Map([["s1", { price: 320, finalPrice: 288, discount: { id: "d2", percentage: 10 } }]]),
    });
    expect(line.basePrice).toBe(320);
    expect(line.price).toBe(288);
    expect(line.discountMeta).toMatchObject({ id: "d2", percentage: 10 });
  });

  it("leaves lines without a fresh document unchanged", () => {
    const items = [productLine, setLine];
    const result = applyFreshPrices(items, { products: new Map(), sets: new Map() });
    expect(result[0]).toBe(productLine);
    expect(result[1]).toBe(setLine);
  });
});
