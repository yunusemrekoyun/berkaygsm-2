import { describe, expect, it } from "vitest";
import Order from "./Order.js";
import Product from "./Product.js";
import { normalizePublicOrderNumber } from "../controllers/orderController.js";

function keys(model) {
  return model.schema.indexes().map(([fields]) => JSON.stringify(fields));
}

describe("hot query indexes", () => {
  it("orders: newest first, per customer and per status", () => {
    const list = keys(Order);
    expect(list).toContain(JSON.stringify({ createdAt: -1 }));
    expect(list).toContain(JSON.stringify({ user: 1, createdAt: -1 }));
    expect(list).toContain(JSON.stringify({ status: 1, createdAt: -1 }));
    // Prefixes of the compounds above are not declared separately.
    expect(list).not.toContain(JSON.stringify({ user: 1 }));
    expect(list).not.toContain(JSON.stringify({ status: 1 }));
  });

  it("products: storefront catalog listing", () => {
    expect(keys(Product)).toContain(
      JSON.stringify({ isActive: 1, listedInCatalog: 1, createdAt: -1, _id: -1 })
    );
  });
});

describe("public order lookup", () => {
  it("normalises order numbers typed in lower case", () => {
    expect(normalizePublicOrderNumber(" ayy-20261203-fb30f2 ")).toBe("AYY-20261203-FB30F2");
  });
});
