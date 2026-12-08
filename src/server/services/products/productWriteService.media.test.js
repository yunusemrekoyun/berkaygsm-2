// Files uploaded for a product that is then not saved are deleted again.
import { beforeEach, describe, expect, it, vi } from "vitest";
import mongoose from "mongoose";

const state = vi.hoisted(() => ({ saveError: null, uploads: 0 }));

vi.mock("../../models/Product.js", () => {
  class FakeProduct {
    constructor(data) {
      Object.assign(this, data);
      this._id = new mongoose.Types.ObjectId();
    }
    async save() {
      if (state.saveError) throw state.saveError;
      return this;
    }
  }
  return { default: FakeProduct };
});
vi.mock("../../models/StockItem.js", () => ({ default: {} }));
vi.mock("../../utils/cloudinaryUpload.js", () => ({
  uploadBufferToCloudinary: vi.fn(async () => {
    state.uploads += 1;
    if (state.uploads === 3) throw new Error("upload failed");
    return { secure_url: `https://cdn/x${state.uploads}.jpg`, public_id: `products/x${state.uploads}` };
  }),
  deleteFromCloudinary: vi.fn(async () => ({ ok: true })),
}));
vi.mock("../../media/config.js", () => ({ resolveMediaFolder: () => "products" }));
vi.mock("./productStockService.js", () => ({
  assertProductStockSkusFree: vi.fn(async () => {}),
  syncProductStockRows: vi.fn(async () => ({ ok: true })),
}));
vi.mock("./productQueryService.js", () => ({ resolveCategory: vi.fn(async () => null) }));

const { deleteFromCloudinary } = await import("../../utils/cloudinaryUpload.js");
const { createProductFromInput } = await import("./productWriteService.js");

const file = () => ({ buffer: Buffer.from("x"), mimetype: "image/jpeg" });

beforeEach(() => {
  vi.clearAllMocks();
  state.saveError = null;
  state.uploads = 0;
});

describe("createProductFromInput uploads", () => {
  it("deletes the uploaded files when the product cannot be saved", async () => {
    state.saveError = Object.assign(new Error("dup"), { code: 11000 });
    await expect(
      createProductFromInput({
        body: {
          name: "Kılıf",
          images: [{ url: "https://cdn/library.jpg", publicId: "products/library" }],
        },
        files: [file(), file()],
        price: 100,
      })
    ).rejects.toThrow("dup");
    const deleted = deleteFromCloudinary.mock.calls.map(([id]) => id).sort();
    expect(deleted).toEqual(["products/x1", "products/x2"]);
  });

  it("uploads nothing when the custom attribute is invalid", async () => {
    await expect(
      createProductFromInput({
        body: { name: "Kılıf", customAttribute: "{bozuk" },
        files: [file()],
        price: 100,
      })
    ).rejects.toThrow();
    expect(state.uploads).toBe(0);
  });

  it("removes the finished uploads when one upload fails", async () => {
    await expect(
      createProductFromInput({ body: { name: "Kılıf" }, files: [file(), file(), file()], price: 100 })
    ).rejects.toThrow("upload failed");
    expect(deleteFromCloudinary.mock.calls.map(([id]) => id).sort()).toEqual([
      "products/x1",
      "products/x2",
    ]);
  });

  it("keeps the files when the product is saved", async () => {
    await createProductFromInput({ body: { name: "Kılıf" }, files: [file()], price: 100 });
    expect(deleteFromCloudinary).not.toHaveBeenCalled();
  });
});
