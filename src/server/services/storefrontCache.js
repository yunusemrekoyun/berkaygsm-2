// Cache tags for the storefront's server-side data caches and the single place
// that expires them after admin writes.
//
// Every unstable_cache() read in storefrontPrefetchService carries one of
// these tags. handleApi calls invalidateAfterApiWrite() after each successful
// write request, so a product/price/hero/banner change shows up on the very
// next storefront request instead of after the 60–300 s revalidate window.

import { revalidateTag } from "next/cache";
import { logger } from "../utils/logger.js";

export const STOREFRONT_TAGS = Object.freeze({
  // products, categories, sets, discounts, stock, heroes, campaigns, reviews
  catalog: "storefront:catalog",
  // site mode, announcement banner, theme (read by the store layout)
  layout: "storefront:layout",
  // about, faq, contact, terms, privacy, shipping-returns
  content: "storefront:content",
});

// First API path segment -> tags to expire after a successful write.
const WRITE_SCOPES = Object.freeze({
  products: [STOREFRONT_TAGS.catalog],
  categories: [STOREFRONT_TAGS.catalog],
  sets: [STOREFRONT_TAGS.catalog],
  discounts: [STOREFRONT_TAGS.catalog],
  "stacked-discount": [STOREFRONT_TAGS.catalog],
  stocks: [STOREFRONT_TAGS.catalog],
  heroes: [STOREFRONT_TAGS.catalog],
  campaigns: [STOREFRONT_TAGS.catalog],
  reviews: [STOREFRONT_TAGS.catalog],
  "site-mode": [STOREFRONT_TAGS.layout],
  "announcement-banner": [STOREFRONT_TAGS.layout],
  theme: [STOREFRONT_TAGS.layout],
  about: [STOREFRONT_TAGS.content],
  faq: [STOREFRONT_TAGS.content],
  contact: [STOREFRONT_TAGS.content],
  terms: [STOREFRONT_TAGS.content],
  privacy: [STOREFRONT_TAGS.content],
  "shipping-returns": [STOREFRONT_TAGS.content],
});

// Public write endpoints under the scopes above that never change cached
// storefront data (and must not let anonymous callers flush the cache).
const IGNORED_WRITES = [["contact", "messages"]];

const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function normalizeSegments(path) {
  if (Array.isArray(path)) return path.map((part) => String(part || ""));
  return String(path || "")
    .split("?")[0]
    .split("/")
    .filter(Boolean);
}

/** Tags a write to `path` (route segments or "/products/:id") should expire. */
export function tagsForApiWrite(method, path) {
  if (READ_METHODS.has(String(method || "").toUpperCase())) return [];
  const segments = normalizeSegments(path);
  if (!segments.length) return [];
  const ignored = IGNORED_WRITES.some((prefix) =>
    prefix.every((part, index) => segments[index] === part),
  );
  if (ignored) return [];
  return WRITE_SCOPES[segments[0]] || [];
}

/** Expires storefront cache tags immediately (next read is a cache miss). */
export function invalidateStorefront(...tags) {
  const unique = Array.from(new Set(tags.flat().filter(Boolean)));
  for (const tag of unique) {
    try {
      revalidateTag(tag, { expire: 0 });
    } catch (error) {
      // Outside a Next request (scripts, tests) there is no cache to expire.
      logger.warn(
        { tag, err: error?.message || String(error) },
        "Storefront cache invalidation skipped",
      );
    }
  }
  return unique;
}

/** Called by handleApi after a request finished; only successful writes count. */
export function invalidateAfterApiWrite({ method, path, status }) {
  const code = Number(status);
  if (!Number.isFinite(code) || code < 200 || code >= 400) return [];
  const tags = tagsForApiWrite(method, path);
  return tags.length ? invalidateStorefront(tags) : [];
}
