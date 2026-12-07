import { describe, expect, it } from "vitest";
import { buildSitemapEntries } from "./sitemap.js";
import { SITE_URL } from "./site.js";

describe("buildSitemapEntries", () => {
  const data = {
    products: [{ slug: "kilif-a", updatedAt: "2026-11-01T10:00:00.000Z" }],
    sets: [],
    categories: [{ slug: "kiliflar", updatedAt: "2026-10-01T10:00:00.000Z" }],
  };

  it("uses slug category URLs and updatedAt as lastModified", () => {
    const entries = buildSitemapEntries(data);
    const category = entries.find((e) => e.url.includes("category="));
    expect(category.url).toBe(`${SITE_URL}/shop?category=kiliflar`);
    expect(category.lastModified.toISOString()).toBe("2026-10-01T10:00:00.000Z");
    const product = entries.find((e) => e.url.endsWith("/product/kilif-a"));
    expect(product.lastModified.toISOString()).toBe("2026-11-01T10:00:00.000Z");
  });

  it("drops /sets while there are no visible sets", () => {
    const urls = buildSitemapEntries(data).map((e) => e.url);
    expect(urls).not.toContain(`${SITE_URL}/sets`);
    const withSets = buildSitemapEntries({
      ...data,
      sets: [{ slug: "set-a", updatedAt: null }],
    }).map((e) => e.url);
    expect(withSets).toContain(`${SITE_URL}/sets`);
    expect(withSets).toContain(`${SITE_URL}/set/set-a`);
  });

  it("dates home and shop by the newest catalog change, never by 'now'", () => {
    const home = buildSitemapEntries(data).find((e) => e.url === `${SITE_URL}/`);
    expect(home.lastModified.toISOString()).toBe("2026-11-01T10:00:00.000Z");
    const about = buildSitemapEntries(data).find((e) => e.url.endsWith("/about"));
    expect(about.lastModified).toBeUndefined();
  });

  it("lists the legal pages", () => {
    const urls = buildSitemapEntries(null).map((e) => e.url);
    expect(urls).toContain(`${SITE_URL}/mesafeli-satis-sozlesmesi`);
    expect(urls).toContain(`${SITE_URL}/on-bilgilendirme-formu`);
    expect(urls).toContain(`${SITE_URL}/satici-bilgileri`);
  });

  it("lists the static pages when the database is unavailable", () => {
    const urls = buildSitemapEntries(null).map((e) => e.url);
    expect(urls).toContain(`${SITE_URL}/shop`);
    expect(urls).toContain(`${SITE_URL}/sets`);
    expect(urls.some((url) => url.includes("/product/"))).toBe(false);
  });
});
