import { unstable_cache } from "next/cache";
import { connectDBForRead } from "../../config/db.js";
import { DEFAULT_LANG, normalizeLang } from "../../utils/i18n.js";
import { STOREFRONT_TAGS } from "../storefrontCache.js";
import { isObjectIdLike } from "../../../lib/categoryUrl.js";
import { toClientSafe } from "./storefrontShapers.js";

const SETS_REVALIDATE_SECONDS = 300;
const CONTENT_REVALIDATE_SECONDS = 600;

// ---------------------------------------------------------------------------
// In-process reads through the public API controllers, so server-rendered
// pages get exactly the payload the browser would fetch from /api.

class CapturedResponse {
  constructor() {
    this.statusCode = 200;
    this.payload = undefined;
  }
  status(code) {
    this.statusCode = code;
    return this;
  }
  json(payload) {
    this.payload = payload;
    return this;
  }
  send(payload) {
    this.payload = payload;
    return this;
  }
  setHeader() {
    return this;
  }
  set() {
    return this;
  }
}

/**
 * Runs a public GET controller in-process. Returns the JSON body for 2xx,
 * null for 404, and throws for anything else, so a failed read is never
 * cached and callers can fall back to the browser-side fetch.
 */
export async function runPublicReadHandler(
  handler,
  { query = {}, params = {} } = {},
) {
  await connectDBForRead();
  const req = {
    method: "GET",
    query,
    params,
    headers: {},
    cookies: {},
    body: {},
  };
  const res = new CapturedResponse();
  await handler(req, res);
  if (res.statusCode === 404) return null;
  if (res.statusCode < 200 || res.statusCode >= 300) {
    const error = new Error(
      res.payload?.message || `Read handler failed (${res.statusCode})`,
    );
    error.status = res.statusCode;
    throw error;
  }
  return toClientSafe(res.payload ?? null);
}

const getCachedSetsPageData = unstable_cache(
  async (lang = DEFAULT_LANG) => {
    const { listSets } = await import("../../controllers/setController.js");
    const body = await runPublicReadHandler(listSets, {
      query: { view: "card", lang },
    });
    return Array.isArray(body?.sets) ? body.sets : [];
  },
  ["storefront-sets-page"],
  { revalidate: SETS_REVALIDATE_SECONDS, tags: [STOREFRONT_TAGS.catalog] },
);

const getCachedSetPageData = unstable_cache(
  async (slug, lang = DEFAULT_LANG) => {
    if (!slug) return null;
    const { getSet } = await import("../../controllers/setController.js");
    const body = await runPublicReadHandler(getSet, {
      query: { lang },
      params: { idOrSlug: slug },
    });
    const setDoc = body?.set || null;
    // Hidden sets are not public pages.
    if (!setDoc || setDoc.show === false) return null;
    return setDoc;
  },
  ["storefront-set-page"],
  { revalidate: SETS_REVALIDATE_SECONDS, tags: [STOREFRONT_TAGS.catalog] },
);

/** Visible sets for /sets (same shape as GET /api/sets?view=card). */
export async function getSetsPageData(lang = DEFAULT_LANG) {
  return getCachedSetsPageData(normalizeLang(lang));
}

/** One visible set by slug (same shape as GET /api/sets/:slug), or null. */
export async function getSetPageData(slug, lang = DEFAULT_LANG) {
  const value = String(slug || "").trim();
  if (!value || isObjectIdLike(value)) return null;
  // Set.slug is `lowercase: true`, so the lookup would match other casing
  // too; null sends the page to the 308 redirect (findRenamedSetSlug).
  if (value !== value.toLowerCase()) return null;
  return getCachedSetPageData(value, normalizeLang(lang));
}

// Content pages: controller module, handler name and response key.
const CONTENT_SOURCES = Object.freeze({
  about: {
    load: () => import("../../controllers/aboutController.js"),
    handler: "getAbout",
    key: "about",
  },
  faq: {
    load: () => import("../../controllers/faqController.js"),
    handler: "getFaqPublic",
    key: "faq",
  },
  contact: {
    load: () => import("../../controllers/contactController.js"),
    handler: "getContact",
    key: "contact",
  },
  terms: {
    load: () => import("../../controllers/termsController.js"),
    handler: "getPublicTerms",
    key: "terms",
  },
  privacy: {
    load: () => import("../../controllers/privacyController.js"),
    handler: "getPublicPrivacy",
    key: "privacy",
  },
  shippingReturns: {
    load: () => import("../../controllers/shippingReturnsController.js"),
    handler: "getPublicShippingReturns",
    key: "page",
  },
});

export const CONTENT_PAGE_KINDS = Object.freeze(Object.keys(CONTENT_SOURCES));

const getCachedContentPageData = unstable_cache(
  async (kind, lang = DEFAULT_LANG) => {
    const source = CONTENT_SOURCES[kind];
    if (!source) return null;
    const controller = await source.load();
    const body = await runPublicReadHandler(controller[source.handler], {
      query: { lang },
    });
    const value = body?.[source.key] ?? null;
    if (value && typeof value === "object" && "translations" in value) {
      // Admin-only data; the public pages never read it.
      const rest = { ...value };
      delete rest.translations;
      return rest;
    }
    return value;
  },
  ["storefront-content-page"],
  { revalidate: CONTENT_REVALIDATE_SECONDS, tags: [STOREFRONT_TAGS.content] },
);

/**
 * Data for a content page, in the shape the page's client API helper returns
 * (e.g. "about" -> the `about` object of GET /api/about). Never throws: on a
 * failure it returns undefined and the page fetches in the browser instead.
 */
export async function getContentPageData(kind, lang = DEFAULT_LANG) {
  try {
    return await getCachedContentPageData(kind, normalizeLang(lang));
  } catch {
    return undefined;
  }
}
