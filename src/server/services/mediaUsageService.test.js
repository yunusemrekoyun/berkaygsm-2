import { describe, expect, it, vi } from "vitest";
import { describeMediaUsages, findMediaUsages } from "./mediaUsageService.js";

function fakeModel(docs) {
  const calls = [];
  const model = {
    calls,
    find(filter) {
      calls.push(filter);
      const chain = {
        limit: () => chain,
        select: () => chain,
        lean: async () => docs,
      };
      return chain;
    },
    countDocuments: vi.fn(async () => docs.length),
  };
  return model;
}

describe("media usage", () => {
  it("lists every place that references the asset", async () => {
    const products = fakeModel([{ name: "Kılıf A" }, { name: "Kılıf B" }]);
    const heroes = fakeModel([{ title: "Kış" }]);
    const banner = fakeModel([]);
    const usages = await findMediaUsages("ceplife/products/abc", [
      { key: "product", label: "Ürün", model: products, paths: ["images.publicId"], nameField: "name" },
      { key: "hero", label: "Ana sayfa görseli", model: heroes, paths: ["image.publicId", "video.publicId"], nameField: "title" },
      { key: "announcement", label: "Duyuru bandı", model: banner, textPaths: ["text"], nameField: "" },
    ]);

    expect(products.calls[0]).toEqual({ "images.publicId": "ceplife/products/abc" });
    expect(heroes.calls[0]).toEqual({
      $or: [{ "image.publicId": "ceplife/products/abc" }, { "video.publicId": "ceplife/products/abc" }],
    });
    expect(banner.calls[0]).toEqual({ text: { $regex: "ceplife/products/abc" } });
    expect(usages).toEqual([
      { key: "product", label: "Ürün", count: 2, names: ["Kılıf A", "Kılıf B"] },
      { key: "hero", label: "Ana sayfa görseli", count: 1, names: ["Kış"] },
    ]);
    expect(describeMediaUsages(usages)).toBe("Ürün: Kılıf A, Kılıf B; Ana sayfa görseli: Kış");
  });

  it("returns nothing for an unused or empty id", async () => {
    const unused = fakeModel([]);
    expect(
      await findMediaUsages("x", [{ key: "p", label: "Ürün", model: unused, paths: ["images.publicId"], nameField: "name" }])
    ).toEqual([]);
    expect(await findMediaUsages("", [])).toEqual([]);
  });

  it("mentions records beyond the listed names", () => {
    expect(
      describeMediaUsages([{ label: "Ürün", count: 7, names: ["A", "B"] }, { label: "İletişim sayfası", count: 1, names: [] }])
    ).toBe("Ürün: A, B ve 5 diğer; İletişim sayfası");
  });
});
