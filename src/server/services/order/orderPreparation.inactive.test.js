// A deactivated product cannot be bought from a cart kept in the browser.
import { describe, expect, it, vi } from "vitest";
import mongoose from "mongoose";

const PRODUCT_ID = String(new mongoose.Types.ObjectId());
const product = {
  _id: PRODUCT_ID,
  name: "USB-C Kablo",
  isActive: false,
  listedInCatalog: true,
  price: 100,
  inventory: [{ color: null, size: null, attributeValue: null, stock: 5 }],
};

function chain(result) {
  const q = { populate: () => q, then: (resolve, reject) => Promise.resolve(result).then(resolve, reject) };
  return q;
}

vi.mock("../../models/Product.js", () => ({ default: { find: vi.fn(() => chain([product])) } }));
vi.mock("../../models/Set.js", () => ({ default: { find: vi.fn(() => chain([])) } }));
vi.mock("../../models/ShippingConfig.js", () => ({ default: { getSingleton: vi.fn(async () => ({})) } }));
vi.mock("../../models/UserDetails.js", () => ({ default: { findOne: vi.fn(async () => null) } }));
vi.mock("../../utils/stockItemHelpers.js", () => ({
  hydrateProductsWithInventory: vi.fn(async () => new Map()),
}));
vi.mock("../../utils/discountHelpers.js", () => ({
  fetchActiveDiscounts: vi.fn(async () => []),
  computeProductDiscountMap: vi.fn(() => new Map()),
  mapDiscountsToSets: vi.fn(() => new Map()),
}));

const { buildOrderPreparation } = await import("./orderPreparation.js");

describe("buildOrderPreparation", () => {
  it("rejects a deactivated product with 409", async () => {
    await expect(
      buildOrderPreparation({
        userId: null,
        addressSnapshot: { fullName: "Ayşe", phone: "05321234567", city: "Kütahya", addressLine: "Merkez" },
        items: [{ kind: "product", id: PRODUCT_ID, qty: 1 }],
      })
    ).rejects.toMatchObject({ status: 409, message: "Ürün artık satışta değil: USB-C Kablo" });
  });
});
