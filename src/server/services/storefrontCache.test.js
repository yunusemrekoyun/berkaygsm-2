import { beforeEach, describe, expect, it, vi } from "vitest";

const revalidateTag = vi.fn();
vi.mock("next/cache", () => ({ revalidateTag: (...args) => revalidateTag(...args) }));
vi.mock("../utils/logger.js", () => ({ logger: { warn: vi.fn() } }));

const {
  STOREFRONT_TAGS,
  invalidateAfterApiWrite,
  invalidateStorefront,
  tagsForApiWrite,
  expireCatalogAfterStockChange,
  flushPendingStorefrontInvalidations,
  pendingStorefrontInvalidations,
} = await import("./storefrontCache.js");

beforeEach(() => {
  revalidateTag.mockReset();
});

describe("tagsForApiWrite", () => {
  it("maps admin writes to the storefront cache they affect", () => {
    expect(tagsForApiWrite("PUT", ["products", ":idOrSlug"])).toEqual([STOREFRONT_TAGS.catalog]);
    expect(tagsForApiWrite("PATCH", "/discounts/abc")).toEqual([STOREFRONT_TAGS.catalog]);
    expect(tagsForApiWrite("PUT", ["stacked-discount", "manage"])).toEqual([STOREFRONT_TAGS.catalog]);
    expect(tagsForApiWrite("POST", ["heroes", "reorder"])).toEqual([STOREFRONT_TAGS.catalog]);
    expect(tagsForApiWrite("PUT", ["site-mode", "manage"])).toEqual([STOREFRONT_TAGS.layout]);
    expect(tagsForApiWrite("PUT", ["announcement-banner", "manage"])).toEqual([STOREFRONT_TAGS.layout]);
    expect(tagsForApiWrite("PUT", ["theme"])).toEqual([STOREFRONT_TAGS.layout]);
    expect(tagsForApiWrite("PUT", ["faq"])).toEqual([STOREFRONT_TAGS.content]);
  });

  it("ignores reads, unrelated routes and public contact messages", () => {
    expect(tagsForApiWrite("GET", ["products"])).toEqual([]);
    expect(tagsForApiWrite("POST", ["orders"])).toEqual([]);
    expect(tagsForApiWrite("POST", ["contact", "messages"])).toEqual([]);
    expect(tagsForApiWrite("PUT", ["contact"])).toEqual([STOREFRONT_TAGS.content]);
  });

  it("does not flush the catalog for a customer review, only for moderation", () => {
    expect(tagsForApiWrite("POST", ["reviews"])).toEqual([]);
    expect(tagsForApiWrite("PATCH", ["reviews", ":id", "approve"])).toEqual([STOREFRONT_TAGS.catalog]);
    expect(tagsForApiWrite("DELETE", ["reviews", ":id"])).toEqual([STOREFRONT_TAGS.catalog]);
  });
});

describe("expireCatalogAfterStockChange", () => {
  it("expires the catalog right away without a session", () => {
    expireCatalogAfterStockChange();
    expect(revalidateTag).toHaveBeenCalledWith(STOREFRONT_TAGS.catalog, { expire: 0 });
  });

  it("waits for the transaction session to end, once per session", async () => {
    const { EventEmitter } = await import("events");
    const session = new EventEmitter();
    session.hasEnded = false;
    expireCatalogAfterStockChange(session);
    expireCatalogAfterStockChange(session);
    expect(revalidateTag).not.toHaveBeenCalled();
    session.emit("ended");
    expect(revalidateTag).toHaveBeenCalledTimes(1);
  });
});

describe("invalidateAfterApiWrite", () => {
  it("expires tags immediately after a successful write", () => {
    const tags = invalidateAfterApiWrite({ method: "PUT", path: ["products", ":id"], status: 200 });
    expect(tags).toEqual([STOREFRONT_TAGS.catalog]);
    expect(revalidateTag).toHaveBeenCalledWith(STOREFRONT_TAGS.catalog, { expire: 0 });
  });

  it("does nothing for failed writes", () => {
    expect(invalidateAfterApiWrite({ method: "PUT", path: ["products"], status: 400 })).toEqual([]);
    expect(invalidateAfterApiWrite({ method: "PUT", path: ["products"], status: undefined })).toEqual([]);
    expect(revalidateTag).not.toHaveBeenCalled();
  });

  it("survives being called outside a Next request", () => {
    revalidateTag.mockImplementation(() => {
      throw new Error("static generation store missing");
    });
    expect(invalidateStorefront(STOREFRONT_TAGS.layout, STOREFRONT_TAGS.layout)).toEqual([
      STOREFRONT_TAGS.layout,
    ]);
    expect(revalidateTag).toHaveBeenCalledTimes(1);
  });
});

describe("background stock changes", () => {
  beforeEach(() => {
    flushPendingStorefrontInvalidations();
    revalidateTag.mockReset();
  });

  it("queues the catalog tag outside a request and expires it on the next request", () => {
    revalidateTag.mockImplementationOnce(() => {
      throw new Error("Invariant: static generation store missing");
    });
    expireCatalogAfterStockChange();
    expect(pendingStorefrontInvalidations()).toEqual([STOREFRONT_TAGS.catalog]);

    revalidateTag.mockReset();
    expect(flushPendingStorefrontInvalidations()).toEqual([STOREFRONT_TAGS.catalog]);
    expect(revalidateTag).toHaveBeenCalledWith(STOREFRONT_TAGS.catalog, { expire: 0 });
    expect(pendingStorefrontInvalidations()).toEqual([]);
    expect(flushPendingStorefrontInvalidations()).toEqual([]);
  });

  it("keeps a tag queued when the flush also runs outside a request", () => {
    revalidateTag.mockImplementation(() => {
      throw new Error("no store");
    });
    invalidateStorefront(STOREFRONT_TAGS.catalog);
    expect(flushPendingStorefrontInvalidations()).toEqual([]);
    expect(pendingStorefrontInvalidations()).toEqual([STOREFRONT_TAGS.catalog]);
    revalidateTag.mockReset();
    flushPendingStorefrontInvalidations();
    expect(pendingStorefrontInvalidations()).toEqual([]);
  });
});

describe("background invalidation", () => {
  it("queues tags from background work instead of calling revalidateTag", async () => {
    flushPendingStorefrontInvalidations();
    revalidateTag.mockReset();
    const { runAsStorefrontBackground } = await import("./storefrontCache.js");

    await runAsStorefrontBackground(async () => {
      await Promise.resolve();
      invalidateStorefront(STOREFRONT_TAGS.catalog);
    });

    expect(revalidateTag).not.toHaveBeenCalled();
    expect(pendingStorefrontInvalidations()).toContain(STOREFRONT_TAGS.catalog);

    expect(flushPendingStorefrontInvalidations()).toContain(STOREFRONT_TAGS.catalog);
    expect(revalidateTag).toHaveBeenCalledWith(STOREFRONT_TAGS.catalog, { expire: 0 });
    expect(pendingStorefrontInvalidations()).toEqual([]);
  });

  it("still expires directly outside the background scope", () => {
    invalidateStorefront(STOREFRONT_TAGS.layout);
    expect(revalidateTag).toHaveBeenCalledWith(STOREFRONT_TAGS.layout, { expire: 0 });
  });
});
