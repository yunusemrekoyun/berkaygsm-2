import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  product: null,
  relatedSets: [],
  updateProductFromInput: vi.fn(),
  createProductFromInput: vi.fn(),
  deleteProductWithAssets: vi.fn(),
  resolveSetsOfDeletedProduct: vi.fn(),
  adjustProductPrices: vi.fn(),
}));

vi.mock("../services/products/productQueryService.js", () => ({
  MAX_LIST_LIMIT: 100,
  findProductByIdOrSlug: async () => mocks.product,
  listProductsPage: vi.fn(),
}));
vi.mock("../services/products/productPresenter.js", () => ({
  presentProductDetail: async (product) => ({ id: product._id }),
  presentSavedProduct: async (product) => ({ id: product._id, saved: true }),
  stripInternalInventoryFields: (presented) => presented,
}));
vi.mock("../services/products/productWriteService.js", () => ({
  adjustProductPrices: mocks.adjustProductPrices,
  createProductFromInput: mocks.createProductFromInput,
  deleteProductWithAssets: mocks.deleteProductWithAssets,
  updateProductFromInput: mocks.updateProductFromInput,
}));
vi.mock("../services/products/productSetUsageService.js", () => ({
  fetchSetsForProduct: async () => mocks.relatedSets,
  resolveSetsOfDeletedProduct: mocks.resolveSetsOfDeletedProduct,
}));

const controller = await import("./productController.js");
const { listProductsPage } = await import("../services/products/productQueryService.js");

function call(handler, { body = {}, query = {}, params = {}, user = null } = {}) {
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
  return handler({ body, query, params, user }, res).then(() => res);
}

beforeEach(() => {
  mocks.product = { _id: "p1", images: [] };
  mocks.relatedSets = [];
  vi.clearAllMocks();
});

describe("productController", () => {
  it("rejects non-default language creates and missing fields", async () => {
    let res = await call(controller.createProduct, { query: { lang: "en" } });
    expect(res.statusCode).toBe(400);
    res = await call(controller.createProduct, { body: { name: "x" } });
    expect(res.payload).toEqual({ message: "Ürün adı ve fiyatı gerekli" });
    res = await call(controller.createProduct, { body: { name: "x", price: "-1" } });
    expect(res.payload).toEqual({ message: "Fiyat geçerli bir sayı olmalı" });
    expect(mocks.createProductFromInput).not.toHaveBeenCalled();
  });

  it("creates with the parsed price and maps duplicate SKU errors", async () => {
    mocks.createProductFromInput.mockResolvedValueOnce({ _id: "new" });
    let res = await call(controller.createProduct, { body: { name: "x", price: "10" } });
    expect(res.statusCode).toBe(201);
    expect(res.payload).toEqual({ product: { id: "new", saved: true } });
    expect(mocks.createProductFromInput.mock.calls[0][0].price).toBe(10);

    mocks.createProductFromInput.mockRejectedValueOnce(
      Object.assign(new Error("dup"), { code: 11000, keyPattern: { sku: 1 } })
    );
    res = await call(controller.createProduct, { body: { name: "x", price: "10" } });
    expect(res.payload).toEqual({ message: "SKU zaten mevcut" });
  });

  it("validates the price before applying an update", async () => {
    let res = await call(controller.updateProduct, {
      params: { idOrSlug: "p1" },
      body: { name: "y", price: "abc" },
    });
    expect(res.statusCode).toBe(400);
    expect(mocks.updateProductFromInput).not.toHaveBeenCalled();

    res = await call(controller.updateProduct, {
      params: { idOrSlug: "p1" },
      body: { price: "5" },
    });
    expect(res.payload).toEqual({ product: { id: "p1", saved: true } });

    mocks.product = null;
    res = await call(controller.updateProduct, { params: { idOrSlug: "nope" } });
    expect(res.statusCode).toBe(404);
  });

  it("asks how to resolve sets before deleting a product used in sets", async () => {
    mocks.relatedSets = [{ id: "s1" }];
    let res = await call(controller.deleteProduct, { params: { idOrSlug: "p1" } });
    expect(res.statusCode).toBe(409);
    expect(res.payload.requiresResolution).toBe(true);

    res = await call(controller.deleteProduct, {
      params: { idOrSlug: "p1" },
      query: { setAction: "bogus" },
    });
    expect(res.statusCode).toBe(400);
    expect(mocks.deleteProductWithAssets).not.toHaveBeenCalled();

    mocks.resolveSetsOfDeletedProduct.mockResolvedValueOnce({ detachedFromSets: [{ id: "s1" }] });
    res = await call(controller.deleteProduct, {
      params: { idOrSlug: "p1" },
      query: { setAction: " Detach " },
    });
    expect(mocks.resolveSetsOfDeletedProduct).toHaveBeenCalledWith(
      mocks.product,
      mocks.relatedSets,
      "detach"
    );
    expect(res.payload).toEqual({ ok: true, detachedFromSets: [{ id: "s1" }] });
  });

  it("deletes a product without sets directly", async () => {
    const res = await call(controller.deleteProduct, { params: { idOrSlug: "p1" } });
    expect(res.payload).toEqual({ ok: true });
    expect(mocks.resolveSetsOfDeletedProduct).not.toHaveBeenCalled();
    expect(mocks.deleteProductWithAssets).toHaveBeenCalledWith(mocks.product);
  });

  it("validates bulk price input", async () => {
    let res = await call(controller.bulkUpdatePrice, {
      body: { scope: "all", adjustType: "percent", value: 2000 },
    });
    expect(res.payload).toEqual({ message: "Yüzdelik zam 1000'i geçemez" });

    mocks.adjustProductPrices.mockResolvedValueOnce({ modifiedCount: 3 });
    res = await call(controller.bulkUpdatePrice, {
      body: {
        scope: "product",
        productIds: ["64b000000000000000000001", "bad"],
        adjustType: "fixed",
        value: "5",
      },
    });
    expect(res.payload).toEqual({
      ok: true,
      updated: 3,
      message: "3 ürünün fiyatı güncellendi",
    });
    const [filter, adjustType, value] = mocks.adjustProductPrices.mock.calls[0];
    expect(filter._id.$in.map(String)).toEqual(["64b000000000000000000001"]);
    expect(adjustType).toBe("fixed");
    expect(value).toBe(5);
  });
});

describe("hidden products", () => {
  it("ignores includeHidden for anonymous visitors", async () => {
    listProductsPage.mockResolvedValue({ products: [] });
    await call(controller.listProducts, { query: { includeHidden: "true" } });
    expect(listProductsPage.mock.calls[0][0].includeHidden).toBe(false);
    await call(controller.listProducts, {
      query: { includeHidden: "true" },
      user: { role: "admin" },
    });
    expect(listProductsPage.mock.calls[1][0].includeHidden).toBe(true);
  });

  it("returns 404 for a hidden product even with includeHidden", async () => {
    mocks.product = { _id: "p1", isActive: false, listedInCatalog: true, images: [] };
    const res = await call(controller.getProduct, {
      params: { idOrSlug: "p1" },
      query: { includeHidden: "true" },
    });
    expect(res.statusCode).toBe(404);
    const admin = await call(controller.getProduct, {
      params: { idOrSlug: "p1" },
      user: { role: "admin" },
    });
    expect(admin.statusCode).toBe(200);
  });

  it("answers an unknown category with 404, not 500", async () => {
    listProductsPage.mockRejectedValue(
      Object.assign(new Error("Kategori bulunamadı"), { status: 404 })
    );
    const res = await call(controller.listProducts, { query: { category: "yok" } });
    expect(res.statusCode).toBe(404);
    expect(res.payload.message).toBe("Kategori bulunamadı");
  });
});
