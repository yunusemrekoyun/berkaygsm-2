// Sets whose component product was deactivated cannot be bought, so the
// storefront hides them (checkout would reject them with 409).
import { beforeEach, describe, expect, it, vi } from "vitest";
import { filterSellableSets, hasInactiveComponent } from "../services/products/setAvailability.js";

const state = vi.hoisted(() => ({ sets: [], set: null }));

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
vi.mock("../utils/discountHelpers.js", async (importOriginal) => ({
  ...(await importOriginal()),
  fetchActiveDiscounts: vi.fn(async () => []),
}));
vi.mock("../utils/stockItemHelpers.js", async (importOriginal) => ({
  ...(await importOriginal()),
  hydrateProductsWithInventory: vi.fn(async () => {}),
}));

const { listSets, getSet } = await import("./setController.js");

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

const active = { _id: "p1", name: "Kılıf", slug: "kilif", isActive: true };
const inactive = { _id: "p2", name: "Kablo", slug: "kablo", isActive: false };
const sellable = { _id: "s1", name: "Set A", slug: "set-a", price: 100, show: true, products: [{ product: active, quantity: 1 }] };
const broken = {
  _id: "s2",
  name: "Set B",
  slug: "set-b",
  price: 100,
  show: true,
  products: [
    { product: active, quantity: 1 },
    { product: inactive, quantity: 1 },
  ],
};

beforeEach(() => {
  state.sets = [sellable, broken];
  state.set = null;
});

describe("set availability helpers", () => {
  it("detects a deactivated component", () => {
    expect(hasInactiveComponent(broken)).toBe(true);
    expect(hasInactiveComponent(sellable)).toBe(false);
    expect(filterSellableSets([sellable, broken])).toEqual([sellable]);
  });
});

describe("storefront sets with a deactivated component", () => {
  it("are left out of the public list", async () => {
    const res = await call(listSets, { query: { view: "card" } });
    expect(res.payload.sets.map((set) => set.slug)).toEqual(["set-a"]);
  });

  it("stay in the admin list with a flag", async () => {
    const res = await call(listSets, {
      query: { view: "card", includeHidden: "true" },
      user: { role: "admin" },
    });
    const bySlug = Object.fromEntries(res.payload.sets.map((set) => [set.slug, set]));
    expect(bySlug["set-b"].hasInactiveComponent).toBe(true);
    expect(bySlug["set-a"].hasInactiveComponent).toBe(false);
  });

  it("return 404 on the set page for customers", async () => {
    state.set = { ...broken, populate: vi.fn(async () => {}) };
    const res = await call(getSet, { params: { idOrSlug: "set-b" } });
    expect(res.statusCode).toBe(404);
  });
});
