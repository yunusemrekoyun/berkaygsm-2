import { describe, expect, it } from "vitest";
import { categoryParamValue, categoryShopPath, isObjectIdLike } from "./categoryUrl.js";

describe("categoryShopPath", () => {
  it("prefers the slug over the id", () => {
    expect(categoryShopPath({ id: "64b000000000000000000001", slug: "kiliflar" })).toBe(
      "/shop?category=kiliflar",
    );
  });

  it("falls back to the id, then to /shop", () => {
    expect(categoryShopPath({ id: "64b000000000000000000001" })).toBe(
      "/shop?category=64b000000000000000000001",
    );
    expect(categoryShopPath(null)).toBe("/shop");
    expect(categoryParamValue("  sarj  ")).toBe("sarj");
  });

  it("recognises Mongo ids", () => {
    expect(isObjectIdLike("64b000000000000000000001")).toBe(true);
    expect(isObjectIdLike("kiliflar")).toBe(false);
  });
});

describe("storefront category links", () => {
  it("are built with categoryShopPath, never from a raw id", async () => {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    const files = ["../screens/ProductDetailPage.jsx", "../components/categories/Categories.jsx"];
    for (const file of files) {
      const source = readFileSync(fileURLToPath(new URL(file, import.meta.url)), "utf8");
      expect(source).toContain("categoryShopPath(");
      expect(source).not.toMatch(/\/shop\?category=\$\{/);
    }
  });
});
