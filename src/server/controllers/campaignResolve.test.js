// The public campaign resolver must not show what the storefront hides.
import mongoose from "mongoose";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ campaign: null, productFilters: [], setFilter: null, sets: [], products: [] }));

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

vi.mock("../models/Campaign.js", () => ({
  default: { findById: vi.fn(async () => state.campaign) },
}));
vi.mock("../models/Product.js", () => ({
  default: {
    find: vi.fn((filter) => {
      state.productFilters.push(filter);
      return chain(state.products);
    }),
  },
}));
vi.mock("../models/Set.js", () => ({
  default: {
    find: vi.fn((filter) => {
      state.setFilter = filter;
      return chain(state.sets);
    }),
  },
}));
vi.mock("../models/Category.js", () => ({ default: { find: vi.fn(() => chain([])) } }));
vi.mock("../models/Discount.js", () => ({ default: { find: vi.fn(() => chain([])) } }));
vi.mock("../utils/cloudinaryUpload.js", () => ({ uploadBufferToCloudinary: vi.fn(), deleteFromCloudinary: vi.fn() }));
vi.mock("../utils/stockItemHelpers.js", () => ({ hydrateProductsWithInventory: vi.fn(async () => {}) }));
vi.mock("../utils/discountHelpers.js", () => ({
  fetchActiveDiscounts: vi.fn(async () => []),
  computeProductDiscountMap: vi.fn(() => new Map()),
  mapDiscountsToSets: vi.fn(() => new Map()),
  applyDiscount: (price) => ({ finalPrice: price }),
}));

const { resolveCampaign } = await import("./campaignController.js");

const id = () => new mongoose.Types.ObjectId();

function campaignDoc(fields) {
  const doc = { _id: id(), title: "Kampanya", isActive: true, translations: {}, ...fields };
  return { ...doc, toObject: () => doc };
}

async function call(campaignId) {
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
  await resolveCampaign({ params: { id: String(campaignId) }, query: {} }, res);
  return res;
}

beforeEach(() => {
  state.campaign = null;
  state.productFilters = [];
  state.setFilter = null;
  state.sets = [];
  state.products = [];
});

describe("GET /campaigns/:id/resolve", () => {
  it("returns 404 for an inactive campaign", async () => {
    state.campaign = campaignDoc({ isActive: false, target: { type: "PRODUCTS", products: [id()] } });
    const res = await call(state.campaign._id);
    expect(res.statusCode).toBe(404);
    expect(state.productFilters).toHaveLength(0);
  });

  it("asks only for active, listed products", async () => {
    state.campaign = campaignDoc({ target: { type: "PRODUCTS", products: [id()] } });
    const res = await call(state.campaign._id);
    expect(res.statusCode).toBe(200);
    const filter = state.productFilters.at(-1);
    expect(filter.isActive).toBe(true);
    expect(filter.listedInCatalog).toEqual({ $ne: false });
  });

  it("leaves out hidden sets and sets with a deactivated component", async () => {
    const visible = { _id: id(), name: "Açık set", slug: "acik", price: 100, show: true, products: [{ product: { _id: id(), isActive: true } }] };
    const broken = { _id: id(), name: "Bozuk set", slug: "bozuk", price: 100, show: true, products: [{ product: { _id: id(), isActive: false } }] };
    state.sets = [visible, broken];
    state.campaign = campaignDoc({ target: { type: "SETS", sets: [visible._id, broken._id] } });
    const res = await call(state.campaign._id);
    expect(res.statusCode).toBe(200);
    expect(state.setFilter.show).toBe(true);
    expect(res.payload.items.map((item) => item.slug)).toEqual(["acik"]);
  });
});
