import { describe, expect, it } from "vitest";
import {
  lineKeyOf,
  makeLineId,
  mergeVariantValues,
  pickInitialVariant,
  planCartAdd,
  mergeDuplicateLines,
} from "./cartLines.js";

const product = {
  id: "p1",
  inventory: [
    { color: null, size: "iPhone 13 Pro", attributeValue: null, stock: 6 },
  ],
};

describe("mergeVariantValues", () => {
  it("lists each model once, keeping the first spelling", () => {
    expect(
      mergeVariantValues(["iPhone 13 Pro", "iPhone 14"], ["iphone 13 pro ", null, ""])
    ).toEqual(["iPhone 13 Pro", "iPhone 14"]);
  });
});

describe("makeLineId", () => {
  it("ignores letter case and spaces in product variants", () => {
    expect(makeLineId("p1", { size: "iPhone 13 Pro" })).toBe(
      makeLineId("p1", { size: " iphone 13 pro" })
    );
  });
});

describe("planCartAdd", () => {
  it("counts both spellings against one stock limit", () => {
    const first = planCartAdd([], product, { size: "iPhone 13 Pro", qty: 6 });
    expect(first.qtyToAdd).toBe(6);
    const cart = [
      { lineId: first.lineId, id: "p1", kind: "product", size: "iPhone 13 Pro", qty: 6 },
    ];
    expect(planCartAdd(cart, product, { size: "iphone 13 pro", qty: 6 }).qtyToAdd).toBe(0);
  });

  it("matches lines saved with the old case-sensitive key", () => {
    const legacy = {
      lineId: "p1||iPhone 13 Pro|",
      id: "p1",
      kind: "product",
      size: "iPhone 13 Pro",
      qty: 4,
    };
    const plan = planCartAdd([legacy], product, { size: "iPhone 13 Pro", qty: 6 });
    expect(lineKeyOf(legacy)).toBe(plan.lineId);
    expect(plan.qtyToAdd).toBe(2);
  });

  it("reports a partial add and a full stop", () => {
    const stocked = { id: "p2", stock: 3 };
    const cart = [{ lineId: "p2|||", id: "p2", kind: "product", qty: 2 }];
    expect(planCartAdd(cart, stocked, { qty: 3 }).qtyToAdd).toBe(1);
    cart[0].qty = 3;
    expect(planCartAdd(cart, stocked, { qty: 1 }).qtyToAdd).toBe(0);
  });

  it("returns null without a product id", () => {
    expect(planCartAdd([], {}, {})).toBeNull();
  });
});

describe("pickInitialVariant", () => {
  const colors = ["Lacivert", "Mandalina"];

  it("starts on the first variant that has stock", () => {
    const inventory = [
      { color: "lacivert", size: null, attributeValue: null, stock: 0 },
      { color: "mandalina", size: null, attributeValue: null, stock: 3 },
    ];
    expect(pickInitialVariant(inventory, { colors })).toEqual({
      color: "Mandalina",
      size: null,
      attribute: null,
    });
  });

  it("falls back to the first options when nothing is in stock", () => {
    const inventory = [{ color: "Lacivert", stock: 0 }];
    expect(
      pickInitialVariant(inventory, { colors, sizes: ["A", "B"] })
    ).toEqual({ color: "Lacivert", size: "A", attribute: null });
  });

  it("skips rows that do not match a listed option", () => {
    const inventory = [
      { color: "Kırmızı", stock: 5 },
      { color: "Mandalina", stock: 1 },
    ];
    expect(pickInitialVariant(inventory, { colors }).color).toBe("Mandalina");
  });
});

describe("mergeDuplicateLines", () => {
  it("merges lines that differ only by letter case and caps them at stock", () => {
    const a = { id: "p1", kind: "product", size: "iPhone 13 Pro", qty: 6, maxQty: 8, lineId: "a" };
    const b = { id: "p1", kind: "product", size: "iphone 13 pro", qty: 6, maxQty: 8, lineId: "b" };
    const c = { id: "p2", kind: "product", qty: 1, lineId: "c" };
    const merged = mergeDuplicateLines([a, b, c]);
    expect(merged).toHaveLength(2);
    expect(merged[0]).toMatchObject({ lineId: "a", qty: 8 });
    expect(merged[1]).toMatchObject({ lineId: "c", qty: 1 });
  });

  it("adds quantities when the stock limit is unknown", () => {
    const a = { id: "p1", kind: "product", color: "Siyah", qty: 2, lineId: "a" };
    const b = { id: "p1", kind: "product", color: "siyah", qty: 3, lineId: "b" };
    expect(mergeDuplicateLines([a, b])).toEqual([expect.objectContaining({ lineId: "a", qty: 5 })]);
  });
});
