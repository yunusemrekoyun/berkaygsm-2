// A hidden set (show=false) cannot be bought from a cart kept in the browser.
import { describe, expect, it, vi } from "vitest";
import mongoose from "mongoose";

const SET_ID = String(new mongoose.Types.ObjectId());
const COMPONENT_ID = String(new mongoose.Types.ObjectId());
const setDoc = { _id: SET_ID, name: "Kılıf + Cam Seti", show: false, price: 300, products: [] };

function chain(result) {
  const q = { populate: () => q, then: (resolve, reject) => Promise.resolve(result).then(resolve, reject) };
  return q;
}

vi.mock("../../models/Product.js", () => ({ default: { find: vi.fn(() => chain([])) } }));
vi.mock("../../models/Set.js", () => ({ default: { find: vi.fn(() => chain([setDoc])) } }));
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

const prepare = () =>
  buildOrderPreparation({
    userId: null,
    addressSnapshot: { fullName: "Ayşe", phone: "05321234567", city: "Kütahya", addressLine: "Merkez" },
    items: [{ kind: "set", id: SET_ID, qty: 1, selections: [{ productId: COMPONENT_ID, qtyInSet: 1 }] }],
  });

describe("buildOrderPreparation set visibility", () => {
  it("rejects a hidden set with 409", async () => {
    setDoc.show = false;
    await expect(prepare()).rejects.toMatchObject({
      status: 409,
      message: "Set artık satışta değil: Kılıf + Cam Seti",
    });
  });

  it("lets a visible set past the visibility check", async () => {
    for (const show of [true, undefined]) {
      setDoc.show = show;
      // The empty set definition fails later, which proves the set itself was accepted.
      await expect(prepare()).rejects.toMatchObject({
        status: 400,
        message: "Set içeriği boş olduğu için siparişe eklenemez",
      });
    }
  });
});
