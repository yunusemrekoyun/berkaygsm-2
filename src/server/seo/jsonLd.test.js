import { describe, expect, it } from "vitest";
import {
  buildBreadcrumbJsonLd,
  buildOrganizationJsonLd,
  buildProductJsonLd,
  categoryTrail,
  serializeJsonLd,
  withCategoryPath,
} from "./jsonLd.js";
import { SITE_URL } from "./site.js";
import { categoryShopPath } from "../../lib/categoryUrl.js";

describe("serializeJsonLd", () => {
  it("cannot break out of the script tag and round-trips", () => {
    const data = { name: "</script><script>alert(1)</script> & co", url: "https://x.y/a" };
    const json = serializeJsonLd(data);
    expect(json).not.toMatch(/<|>|&/);
    expect(JSON.parse(json)).toEqual(data);
  });

  it("leaves no plain URL followed by a quote (source of the %5C requests)", () => {
    const json = serializeJsonLd(buildOrganizationJsonLd());
    expect(json).not.toContain("https://");
    expect(json).toContain("ceplife-logo-cropped.png");
    expect(JSON.parse(json).logo).toBe(`${SITE_URL}/ceplife-logo-cropped.png`);
  });
});

const baseProduct = {
  name: "MagSafe Şeffaf Kılıf",
  slug: "magsafe-seffaf-kilif",
  price: 499,
  finalPrice: 399.5,
  description: "<p>Şeffaf, ince kılıf.</p>",
  images: [{ url: "https://media.ceplife.com/products/1.jpg" }, { url: "" }],
  inventory: [{ stockCatalog: 3, stockSet: 0, stock: 3 }],
  category: { name: "Kılıflar", slug: "kiliflar" },
  sku: "KLF-001",
};

describe("buildProductJsonLd", () => {
  it("builds Product + Offer with TRY price, stock, brand and sku", () => {
    const data = buildProductJsonLd(baseProduct);
    expect(data["@type"]).toBe("Product");
    expect(data.url).toBe(`${SITE_URL}/product/magsafe-seffaf-kilif`);
    expect(data.image).toEqual(["https://media.ceplife.com/products/1.jpg"]);
    expect(data.brand).toEqual({ "@type": "Brand", name: "CepLife" });
    expect(data.sku).toBe("KLF-001");
    expect(data.description).toBe("Şeffaf, ince kılıf.");
    expect(data.offers).toMatchObject({
      "@type": "Offer",
      price: "399.50",
      priceCurrency: "TRY",
      availability: "https://schema.org/InStock",
      url: data.url,
    });
    expect(data.offers.priceSpecification).toMatchObject({
      priceType: "https://schema.org/StrikethroughPrice",
      price: "499.00",
    });
  });

  it("reports out of stock and skips the list price when not discounted", () => {
    const data = buildProductJsonLd({
      ...baseProduct,
      finalPrice: 499,
      sku: null,
      inventory: [{ stockCatalog: 0, stockSet: 0, stock: 0 }],
    });
    expect(data.offers.availability).toBe("https://schema.org/OutOfStock");
    expect(data.offers.priceSpecification).toBeUndefined();
    expect(data.sku).toBeUndefined();
  });

  it("reports products without stock rows as out of stock, like checkout", () => {
    expect(buildProductJsonLd({ ...baseProduct, inventory: [] }).offers.availability).toBe(
      "https://schema.org/OutOfStock"
    );
    expect(buildProductJsonLd({ ...baseProduct, inventory: undefined }).offers.availability).toBe(
      "https://schema.org/OutOfStock"
    );
  });

  it("falls back to the logo when there is no image", () => {
    const data = buildProductJsonLd({ ...baseProduct, images: [] });
    expect(data.image).toEqual([`${SITE_URL}/ceplife-logo-cropped.png`]);
  });
});

describe("breadcrumbs", () => {
  it("numbers items and resolves absolute URLs", () => {
    const data = buildBreadcrumbJsonLd([
      { name: "Ana Sayfa", path: "/" },
      { name: "", path: "/skip" },
      { name: "Setler", path: "/sets" },
    ]);
    expect(data.itemListElement).toEqual([
      { "@type": "ListItem", position: 1, name: "Ana Sayfa", item: `${SITE_URL}/` },
      { "@type": "ListItem", position: 2, name: "Setler", item: `${SITE_URL}/sets` },
    ]);
    expect(buildBreadcrumbJsonLd([])).toBeNull();
  });

  it("builds the category trail with parents in slug form", () => {
    const trail = categoryTrail(
      {
        name: "iPhone Kılıfları",
        slug: "iphone-kiliflari",
        path: [{ id: "1", name: "Kılıflar", slug: "kiliflar" }],
      },
      categoryShopPath,
    );
    expect(trail.map((item) => item.path)).toEqual([
      "/",
      "/shop",
      "/shop?category=kiliflar",
      "/shop?category=iphone-kiliflari",
    ]);
  });

  it("gives a product's category the same parents as the category page", () => {
    const nodes = [
      { id: "1", name: "Kılıflar", slug: "kiliflar", path: [] },
      {
        id: "2",
        name: "iPhone Kılıfları",
        slug: "iphone-kiliflari",
        path: [{ id: "1", name: "Kılıflar", slug: "kiliflar" }],
      },
    ];
    const category = withCategoryPath({ id: "2", name: "iPhone Kılıfları", slug: "iphone-kiliflari" }, nodes);
    expect(categoryTrail(category, categoryShopPath).map((item) => item.name)).toEqual([
      "Ana Sayfa",
      "Ürünler",
      "Kılıflar",
      "iPhone Kılıfları",
    ]);
    const unknown = { id: "9", name: "Eski" };
    expect(withCategoryPath(unknown, nodes)).toBe(unknown);
  });
});
