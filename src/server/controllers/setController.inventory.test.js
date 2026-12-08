// Public set responses hide the internal stock fields of each component.
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ set: null, sets: [] }));

function chain(result) {
  const q = {
    sort: () => q,
    limit: () => q,
    populate: () => q,
    lean: () => q,
    then: (resolve, reject) => Promise.resolve(result).then(resolve, reject),
  };
  return q;
}

vi.mock("../models/Set.js", () => ({
  default: {
    find: vi.fn(() => chain(state.sets)),
    findOne: vi.fn(async () => state.set),
    findById: vi.fn(async () => state.set),
  },
}));
vi.mock("../utils/stockItemHelpers.js", () => ({
  hydrateProductsWithInventory: vi.fn(async (products) => {
    products.forEach((product) => {
      product.inventory = [
        { color: "Siyah", stockCatalog: 3, stockItemId: "si1", sku: "SKU-1", note: "raf 2" },
      ];
    });
  }),
}));
vi.mock("../utils/discountHelpers.js", () => ({
  fetchActiveDiscounts: vi.fn(async () => []),
  mapDiscountsToSets: vi.fn(() => new Map()),
  applyDiscount: (price) => ({ finalPrice: price, discount: null }),
}));

const { getSet, listSets } = await import("./setController.js");

function makeSet() {
  const product = { _id: "p1", name: "Kılıf", isActive: true, translations: {} };
  return {
    _id: "s1",
    slug: "set",
    name: "Set",
    price: 100,
    show: true,
    translations: {},
    products: [{ product, quantity: 1 }],
    async populate() {
      return this;
    },
    set(key, value) {
      this[key] = value;
    },
  };
}

function call(handler, { query = {}, params = {}, user = null } = {}) {
  const res = {
    statusCode: 200,
    payload: undefined,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.payload = payload;
      return this;
    },
  };
  return handler({ query, params, user }, res).then(() => res);
}

beforeEach(() => {
  state.set = makeSet();
  state.sets = [makeSet()];
});

describe("set component inventory", () => {
  it("strips stock item ids, SKUs and notes for the public set page", async () => {
    const res = await call(getSet, { params: { idOrSlug: "set" } });
    expect(res.statusCode).toBe(200);
    const row = res.payload.set.products[0].product.inventory[0];
    expect(row).toEqual({ color: "Siyah", stockCatalog: 3 });
  });

  it("strips them in the public set list", async () => {
    const res = await call(listSets);
    const row = res.payload.sets[0].products[0].product.inventory[0];
    expect(row.stockItemId).toBeUndefined();
    expect(row.sku).toBeUndefined();
    expect(row.note).toBeUndefined();
  });

  it("keeps them for admins", async () => {
    const res = await call(getSet, { params: { idOrSlug: "set" }, user: { role: "admin" } });
    const row = res.payload.set.products[0].product.inventory[0];
    expect(row.stockItemId).toBe("si1");
    expect(row.sku).toBe("SKU-1");
  });
});
