import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../config/cloudinary.js", () => ({ default: {}, configureCloudinary: vi.fn() }));
const deleteMediaResource = vi.fn(async () => ({ result: "ok" }));
vi.mock("../media/provider.js", () => ({
  deleteMediaResource: (...args) => deleteMediaResource(...args),
  getMediaProviderName: () => "local",
  getMediaUsage: vi.fn(),
  listMediaResources: vi.fn(),
}));
const findMediaUsages = vi.fn();
vi.mock("../services/mediaUsageService.js", async (importOriginal) => ({
  ...(await importOriginal()),
  findMediaUsages: (...args) => findMediaUsages(...args),
}));

const { deleteCloudinaryResource } = await import("./mediaController.js");

function mockRes() {
  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      res.statusCode = code;
      return res;
    },
    json(payload) {
      res.body = payload;
      return res;
    },
  };
  return res;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("media delete", () => {
  it("refuses to delete an asset that is still used", async () => {
    findMediaUsages.mockResolvedValue([{ key: "product", label: "Ürün", count: 1, names: ["Kılıf"] }]);
    const res = mockRes();
    await deleteCloudinaryResource({ params: { publicId: "ceplife/products/a" }, query: {} }, res);
    expect(res.statusCode).toBe(409);
    expect(res.body.code).toBe("MEDIA_IN_USE");
    expect(res.body.message).toContain("Ürün: Kılıf");
    expect(deleteMediaResource).not.toHaveBeenCalled();
  });

  it("deletes an unused asset", async () => {
    findMediaUsages.mockResolvedValue([]);
    const res = mockRes();
    await deleteCloudinaryResource({ params: { publicId: "ceplife/products/a" }, query: {} }, res);
    expect(res.statusCode).toBe(200);
    expect(deleteMediaResource).toHaveBeenCalledWith("ceplife/products/a", {
      resourceType: "image",
      invalidate: false,
    });
  });
});
