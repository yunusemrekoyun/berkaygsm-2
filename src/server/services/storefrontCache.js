// Cache tags for the storefront's server-side data caches and the single place
// that expires them after admin writes.
//
// Every unstable_cache() read in storefrontPrefetchService carries one of
// these tags. handleApi calls invalidateAfterApiWrite() after each successful
// write request, so a product/price/hero/banner change shows up on the very
// next storefront request instead of after the 60–300 s revalidate window.

import { AsyncLocalStorage } from "node:async_hooks";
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
// `path` is a prefix unless `exact`; `method` limits the rule to one verb.
const IGNORED_WRITES = [
  { path: ["contact", "messages"] },
  // Customer reviews are created unapproved; only moderation (approve /
  // delete, admin only) changes what the storefront shows.
  { path: ["reviews"], method: "POST", exact: true },
];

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
  const verb = String(method || "").toUpperCase();
  const ignored = IGNORED_WRITES.some(
    (rule) =>
      (!rule.method || rule.method === verb) &&
      (!rule.exact || rule.path.length === segments.length) &&
      rule.path.every((part, index) => segments[index] === part),
  );
  if (ignored) return [];
  return WRITE_SCOPES[segments[0]] || [];
}

// Tags queued by background work (Paynet session maintenance) or whose expiry
// failed because no Next request was active. The next API request expires
// them; see flushPendingStorefrontInvalidations().
const pendingTags = (globalThis.__storefrontPendingTags ||= new Set());

// Marks background work. A fire-and-forget task started from a request
// inherits that request's work store; once the request has closed,
// revalidateTag() does not throw but the tag is silently dropped. Inside this
// scope tags are always queued instead.
const backgroundScope = (globalThis.__storefrontBackgroundScope ||= new AsyncLocalStorage());

/** Runs `fn` as background work: its cache invalidations are queued. */
export function runAsStorefrontBackground(fn) {
  return backgroundScope.run(true, fn);
}

/** Expires storefront cache tags immediately (next read is a cache miss). */
export function invalidateStorefront(...tags) {
  const unique = Array.from(new Set(tags.flat().filter(Boolean)));
  const background = backgroundScope.getStore() === true;
  for (const tag of unique) {
    if (background) {
      pendingTags.add(tag);
      continue;
    }
    try {
      revalidateTag(tag, { expire: 0 });
    } catch (error) {
      // Outside a Next request there is no work store: queue the tag.
      pendingTags.add(tag);
      logger.warn(
        { tag, err: error?.message || String(error) },
        "Storefront cache invalidation deferred",
      );
    }
  }
  return unique;
}

/** Tags still waiting for a request to expire them (for tests/diagnostics). */
export function pendingStorefrontInvalidations() {
  return Array.from(pendingTags);
}

/**
 * Expires queued tags. Call it while a Next request is active (handleApi,
 * cron routes); a tag that still fails stays queued.
 */
export function flushPendingStorefrontInvalidations() {
  if (!pendingTags.size) return [];
  const tags = Array.from(pendingTags);
  pendingTags.clear();
  const flushed = [];
  for (const tag of tags) {
    try {
      revalidateTag(tag, { expire: 0 });
      flushed.push(tag);
    } catch {
      pendingTags.add(tag);
    }
  }
  return flushed;
}

/** Called by handleApi after a request finished; only successful writes count. */
export function invalidateAfterApiWrite({ method, path, status }) {
  const code = Number(status);
  if (!Number.isFinite(code) || code < 200 || code >= 400) return [];
  const tags = tagsForApiWrite(method, path);
  return tags.length ? invalidateStorefront(tags) : [];
}

const sessionsAwaitingExpiry = new WeakSet();

/**
 * Stock changed outside the admin API (order, payment, reservation release):
 * expire the catalog so stock badges and availability are not served stale.
 * Inside a transaction the expiry waits until the session ends, so a fresh
 * read cannot cache the not-yet-committed state.
 */
export function expireCatalogAfterStockChange(session = null) {
  if (session && typeof session.once === "function" && !session.hasEnded) {
    if (sessionsAwaitingExpiry.has(session)) return;
    sessionsAwaitingExpiry.add(session);
    session.once("ended", () => {
      sessionsAwaitingExpiry.delete(session);
      invalidateStorefront(STOREFRONT_TAGS.catalog);
    });
    return;
  }
  invalidateStorefront(STOREFRONT_TAGS.catalog);
}
