import { describe, expect, it } from "vitest";
import {
  NOINDEX_PAGE_TITLES,
  STATIC_PAGE_SEO,
  buildCategoryMetadata,
  buildContentPageMetadata,
  buildNoindexMetadata,
  buildPageMetadata,
  buildProductMetadata,
  buildSetMetadata,
  buildShopMetadata,
  buildStaticPageMetadata,
} from "./metadata.js";
import { SITE_URL, absoluteUrl, toMetaDescription } from "./site.js";

describe("buildPageMetadata", () => {
  it("sets a self-referencing canonical and matching og:url", () => {
    const meta = buildPageMetadata({ title: "Tüm Ürünler", path: "/shop" });
    expect(meta.alternates.canonical).toBe(`${SITE_URL}/shop`);
    expect(meta.openGraph.url).toBe(`${SITE_URL}/shop`);
    expect(meta.title).toBe("Tüm Ürünler");
    expect(meta.openGraph.title).toBe("Tüm Ürünler | CepLife");
    expect(meta.openGraph.type).toBe("website");
    expect(meta.robots).toBeUndefined();
  });

  it("falls back to the default share image", () => {
    const meta = buildPageMetadata({ title: "X", path: "/x" });
    expect(meta.openGraph.images[0]).toMatchObject({
      url: `${SITE_URL}/og-image.png`,
      width: 1200,
      height: 630,
    });
    expect(meta.twitter.images).toEqual([`${SITE_URL}/og-image.png`]);
  });

  it("marks noindex pages and omits the canonical without a path", () => {
    const meta = buildPageMetadata({ title: "Arama", noindex: true });
    expect(meta.alternates).toBeUndefined();
    expect(meta.robots).toMatchObject({ index: false, follow: true });
  });
});

describe("static and private pages", () => {
  it("gives every static page its own title, description and canonical", () => {
    const titles = new Set();
    for (const path of Object.keys(STATIC_PAGE_SEO)) {
      const meta = buildStaticPageMetadata(path);
      expect(meta.alternates.canonical).toBe(absoluteUrl(path));
      expect(meta.description.length).toBeGreaterThan(40);
      titles.add(typeof meta.title === "string" ? meta.title : meta.title.absolute);
    }
    expect(titles.size).toBe(Object.keys(STATIC_PAGE_SEO).length);
  });

  it("uses an absolute title on the home page", () => {
    expect(buildStaticPageMetadata("/").title).toEqual({
      absolute: "CepLife — Telefon Aksesuarları",
    });
  });

  it("noindexes cart, checkout, account and admin", () => {
    for (const key of ["cart", "checkout", "checkoutSuccess", "account", "admin"]) {
      const meta = buildNoindexMetadata(NOINDEX_PAGE_TITLES[key]);
      expect(meta.robots.index).toBe(false);
      expect(meta.alternates).toBeUndefined();
    }
  });

  it("lets admin SEO fields override content page defaults", () => {
    const meta = buildContentPageMetadata("/faq", {
      seo: { title: "Yardım", description: "Kargo ve iade soruları." },
    });
    expect(meta.title).toBe("Yardım");
    expect(meta.description).toBe("Kargo ve iade soruları.");
    expect(meta.alternates.canonical).toBe(`${SITE_URL}/faq`);
    expect(buildContentPageMetadata("/faq", null).title).toBe(
      "Sıkça Sorulan Sorular",
    );
  });
});

describe("catalog metadata", () => {
  it("canonicalises category views to the slug URL", () => {
    const meta = buildCategoryMetadata({
      id: "64b000000000000000000001",
      slug: "telefon-kiliflari",
      name: "Telefon Kılıfları",
    });
    expect(meta.alternates.canonical).toBe(
      `${SITE_URL}/shop?category=telefon-kiliflari`,
    );
    expect(meta.title).toBe("Telefon Kılıfları");
    expect(meta.description).toContain("telefon kılıfları");
  });

  it("builds product metadata without og:type (rendered by the page)", () => {
    const meta = buildProductMetadata({
      name: "iPhone 15 Kılıf",
      slug: "iphone-15-kilif",
      description: "<p>Darbeye   dayanıklı</p>",
      images: [{ url: "https://media.ceplife.com/products/a.jpg", width: 800, height: 800 }],
    });
    expect(meta.alternates.canonical).toBe(`${SITE_URL}/product/iphone-15-kilif`);
    expect(meta.description).toBe("Darbeye dayanıklı");
    expect(meta.openGraph.type).toBeUndefined();
    expect(meta.openGraph.images[0].url).toBe(
      "https://media.ceplife.com/products/a.jpg",
    );
  });

  it("builds set metadata with a fallback description", () => {
    const meta = buildSetMetadata({ name: "Başlangıç Seti", slug: "baslangic-seti" });
    expect(meta.alternates.canonical).toBe(`${SITE_URL}/set/baslangic-seti`);
    expect(meta.description).toContain("Başlangıç Seti");
  });
});

describe("toMetaDescription", () => {
  it("strips tags and cuts long text at a word boundary", () => {
    const long = `<b>${"kelime ".repeat(60)}</b>`;
    const result = toMetaDescription(long, 50);
    expect(result.length).toBeLessThanOrEqual(50);
    expect(result.endsWith("…")).toBe(true);
    expect(result).not.toContain("<");
  });
});

describe("buildShopMetadata", () => {
  it("serves a noindex page without canonical when the category could not be resolved", () => {
    const meta = buildShopMetadata({ unresolved: true });
    expect(meta.robots).toMatchObject({ index: false });
    expect(meta.alternates).toBeUndefined();
  });

  it("keeps the /shop canonical and indexing otherwise", () => {
    const meta = buildShopMetadata({});
    expect(meta.alternates.canonical).toContain("/shop");
    expect(buildShopMetadata({ searchQuery: "kılıf" }).robots).toMatchObject({ index: false });
  });
});
