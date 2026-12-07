import { categoryShopPath } from "../../lib/categoryUrl.js";
import { absoluteUrl } from "./site.js";

const STATIC_ROUTES = [
  { path: "/", priority: 1.0, changeFrequency: "daily" },
  { path: "/shop", priority: 0.9, changeFrequency: "daily" },
  { path: "/sets", priority: 0.8, changeFrequency: "weekly", needsSets: true },
  { path: "/about", priority: 0.5, changeFrequency: "monthly" },
  { path: "/contact", priority: 0.5, changeFrequency: "monthly" },
  { path: "/faq", priority: 0.4, changeFrequency: "monthly" },
  { path: "/shipping-returns", priority: 0.4, changeFrequency: "monthly" },
  { path: "/privacy", priority: 0.3, changeFrequency: "yearly" },
  { path: "/terms", priority: 0.3, changeFrequency: "yearly" },
  { path: "/mesafeli-satis-sozlesmesi", priority: 0.3, changeFrequency: "yearly" },
  { path: "/on-bilgilendirme-formu", priority: 0.3, changeFrequency: "yearly" },
  { path: "/satici-bilgileri", priority: 0.3, changeFrequency: "yearly" },
];

function toDate(value) {
  if (!value) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

function latest(dates) {
  const valid = dates.filter(Boolean);
  if (!valid.length) return undefined;
  return new Date(Math.max(...valid.map((date) => date.getTime())));
}

/**
 * Sitemap entries from { products, sets, categories } (each a list of
 * { slug, updatedAt }) as returned by getSitemapData(). Only public items are
 * passed in; category URLs use the canonical /shop?category=<slug> form.
 * With no data (database unreachable) only the static pages are listed.
 */
export function buildSitemapEntries(data) {
  const products = Array.isArray(data?.products) ? data.products : [];
  const sets = Array.isArray(data?.sets) ? data.sets : [];
  const categories = Array.isArray(data?.categories) ? data.categories : [];
  const catalogUpdatedAt = latest(
    [...products, ...categories].map((item) => toDate(item.updatedAt)),
  );
  const setsUpdatedAt = latest(sets.map((item) => toDate(item.updatedAt)));

  const staticEntries = STATIC_ROUTES.filter(
    (route) => !route.needsSets || !data || sets.length > 0,
  ).map(({ path, priority, changeFrequency }) => {
    let lastModified;
    if (path === "/" || path === "/shop") lastModified = catalogUpdatedAt;
    if (path === "/sets") lastModified = setsUpdatedAt;
    return {
      url: absoluteUrl(path),
      ...(lastModified ? { lastModified } : {}),
      changeFrequency,
      priority,
    };
  });

  const entry = (path, updatedAt, priority) => {
    const lastModified = toDate(updatedAt);
    return {
      url: absoluteUrl(path),
      ...(lastModified ? { lastModified } : {}),
      changeFrequency: "weekly",
      priority,
    };
  };

  return [
    ...staticEntries,
    ...categories.map((c) => entry(categoryShopPath(c), c.updatedAt, 0.7)),
    ...products.map((p) =>
      entry(`/product/${encodeURIComponent(p.slug)}`, p.updatedAt, 0.8),
    ),
    ...sets.map((s) =>
      entry(`/set/${encodeURIComponent(s.slug)}`, s.updatedAt, 0.7),
    ),
  ];
}
