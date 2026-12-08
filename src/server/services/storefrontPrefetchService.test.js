import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  categories: [],
  products: [],
  renamedCategory: null,
  renamedProduct: null,
  setLookup: null,
  dbDown: false,
}));

function chain(result) {
  const query = {
    sort: () => query,
    limit: () => query,
    populate: () => query,
    select: () => query,
    lean: async () => {
      if (state.dbDown) throw new Error("server selection timed out");
      return typeof result === "function" ? result() : result;
    },
  };
  return query;
}

vi.mock("next/cache", () => ({
  unstable_cache: (fn) => fn,
  revalidateTag: vi.fn(),
}));
vi.mock("../config/db.js", () => ({
  connectDB: async () => {
    if (state.dbDown) throw new Error("server selection timed out");
  },
  connectDBForRead: async () => {
    if (state.dbDown) throw new Error("Veritabanı şu anda kullanılamıyor");
  },
}));
vi.mock("../models/Category.js", () => ({
  default: {
    find: () => chain(() => state.categories),
    findOne: () => chain(() => state.renamedCategory),
  },
}));
vi.mock("../models/Product.js", () => ({
  default: {
    find: () => chain(() => state.products),
    findOne: () => chain(() => state.renamedProduct),
  },
}));
vi.mock("../models/Set.js", () => ({
  default: {
    find: () => chain([]),
    findOne: (filter) => chain(() => (state.setLookup ? state.setLookup(filter) : null)),
  },
}));
vi.mock("../utils/discountHelpers.js", () => ({
  fetchActiveDiscounts: async () => [],
  computeProductDiscountMap: () => new Map(),
  mapDiscountsToSets: () => new Map(),
  applyDiscount: (price) => ({ finalPrice: price, discount: null }),
}));
vi.mock("../utils/stockItemHelpers.js", () => ({
  hydrateProductsWithInventory: async () => new Map(),
}));

const service = await import("./storefrontPrefetchService.js");

const ROOT = "64b000000000000000000001";
const CHILD = "64b000000000000000000002";
const OTHER = "64b000000000000000000003";

function category(id, name, slug, parent = null, ancestors = []) {
  return { _id: id, name, slug, parent, ancestors, level: ancestors.length, sortOrder: 0 };
}

function product(id, slug, categoryDoc) {
  return {
    _id: id,
    name: slug,
    slug,
    price: 100,
    images: [],
    category: categoryDoc,
    isActive: true,
    listedInCatalog: true,
  };
}

beforeEach(() => {
  state.dbDown = false;
  state.renamedCategory = null;
  state.renamedProduct = null;
  const root = category(ROOT, "Kılıflar", "kiliflar");
  const child = category(CHILD, "iPhone Kılıfları", "iphone-kiliflari", ROOT, [ROOT]);
  const other = category(OTHER, "Şarj Aletleri", "sarj-aletleri");
  state.categories = [root, child, other];
  state.products = [
    product("p1", "kilif-a", root),
    product("p2", "iphone-kilif", child),
    product("p3", "sarj-a", other),
  ];
});

describe("flattenCategoryTree", () => {
  it("keeps each node's parent chain", () => {
    const flat = service.flattenCategoryTree([
      { id: "a", name: "A", slug: "a", children: [{ id: "b", name: "B", slug: "b", children: [] }] },
    ]);
    expect(flat.map((n) => n.id)).toEqual(["a", "b"]);
    expect(flat[1].path).toEqual([{ id: "a", name: "A", slug: "a" }]);
  });
});

describe("resolveShopCategory", () => {
  it("renders the current slug", async () => {
    const result = await service.resolveShopCategory("iphone-kiliflari");
    expect(result.category).toMatchObject({ id: CHILD, slug: "iphone-kiliflari" });
    expect(result.category.path.map((n) => n.slug)).toEqual(["kiliflar"]);
  });

  it("redirects id links and other casing to the slug", async () => {
    expect((await service.resolveShopCategory(ROOT)).redirectTo.slug).toBe("kiliflar");
    expect((await service.resolveShopCategory("Kiliflar")).redirectTo.slug).toBe("kiliflar");
  });

  it("redirects renamed categories via previousSlugs", async () => {
    state.renamedCategory = { _id: OTHER };
    expect((await service.resolveShopCategory("sarj-cihazlari")).redirectTo.slug).toBe(
      "sarj-aletleri",
    );
  });

  it("reports unknown categories as missing", async () => {
    expect(await service.resolveShopCategory("yok-boyle-bir-sey")).toEqual({ missing: true });
    expect(await service.resolveShopCategory("64b0000000000000000000ff")).toEqual({ missing: true });
    expect(await service.resolveShopCategory("")).toEqual({});
  });
});

describe("getShopPageData", () => {
  it("returns every product without a category", async () => {
    const data = await service.getShopPageData("tr");
    expect(data.products.map((p) => p.slug).sort()).toEqual(["iphone-kilif", "kilif-a", "sarj-a"]);
    expect(data.scope).toBeNull();
  });

  it("filters to the category and its sub-categories on the server", async () => {
    const { category: root } = await service.resolveShopCategory("kiliflar");
    const data = await service.getShopPageData("tr", { category: root });
    expect(data.products.map((p) => p.slug).sort()).toEqual(["iphone-kilif", "kilif-a"]);
    expect(data.scope).toEqual({ categoryId: ROOT, categorySlug: "kiliflar" });
  });
});

describe("renamed product lookup", () => {
  it("returns the new slug for an old one", async () => {
    state.renamedProduct = { slug: "yeni-kilif" };
    expect(await service.findRenamedProductSlug("eski-kilif")).toBe("yeni-kilif");
    state.renamedProduct = null;
    expect(await service.findRenamedProductSlug("eski-kilif")).toBeNull();
  });
});

describe("renamed set lookup", () => {
  const ID = "64b7f0c2a1b2c3d4e5f60719";
  const set = { _id: ID, slug: "kilif-seti", products: [{ product: { isActive: true } }] };
  const lookup = (filter) =>
    (filter._id && filter._id === set._id) || filter.slug === set.slug ? set : null;

  it("redirects id and other-casing links of a sellable set", async () => {
    state.setLookup = lookup;
    set.products[0].product.isActive = true;
    expect(await service.findRenamedSetSlug(ID)).toBe("kilif-seti");
    expect(await service.findRenamedSetSlug("Kilif-Seti")).toBe("kilif-seti");
    state.setLookup = null;
  });

  it("gives no redirect for a set hidden by a deactivated component", async () => {
    state.setLookup = lookup;
    set.products[0].product.isActive = false;
    expect(await service.findRenamedSetSlug(ID)).toBeNull();
    expect(await service.findRenamedSetSlug("Kilif-Seti")).toBeNull();
    state.setLookup = null;
  });
});

describe("page data for other casing", () => {
  // Mongoose lowercases slug filters (the schema field is lowercase: true),
  // so these mocks match regardless of case, like the real models do.
  it("returns no product page for an uppercase slug, so the page redirects", async () => {
    state.renamedProduct = product("p9", "iphone-15-kilif", null);
    expect(await service.getProductPageData("IPhone-15-Kilif")).toBeNull();
    expect(await service.findRenamedProductSlug("IPhone-15-Kilif")).toBe("iphone-15-kilif");
  });

  it("returns no set page for an uppercase slug, so the page redirects", async () => {
    const set = { _id: "64b7f0c2a1b2c3d4e5f60720", slug: "kilif-seti", show: true, products: [] };
    state.setLookup = (filter) =>
      String(filter.slug || "").toLowerCase() === set.slug ? set : null;
    expect(await service.getSetPageData("Kilif-Seti")).toBeNull();
    state.setLookup = null;
  });
});

describe("findCanonicalSlug", () => {
  const ID = "64b7f0c2a1b2c3d4e5f60718";
  const docs = [{ _id: ID, slug: "iphone-15-kilif", previousSlugs: ["eski-kilif"] }];
  const Model = {
    findOne(filter) {
      const found = docs.find(
        (doc) =>
          (filter._id && doc._id === filter._id) ||
          (filter.slug && doc.slug === filter.slug) ||
          (filter.previousSlugs && doc.previousSlugs.includes(filter.previousSlugs))
      );
      return chain(found || null);
    },
  };

  it("redirects id links, other casing and old slugs to the current slug", async () => {
    expect(await service.findCanonicalSlug(Model, {}, ID)).toBe("iphone-15-kilif");
    expect(await service.findCanonicalSlug(Model, {}, "iPhone-15-Kilif")).toBe("iphone-15-kilif");
    expect(await service.findCanonicalSlug(Model, {}, "Eski-Kilif")).toBe("iphone-15-kilif");
  });

  it("returns null for unknown or already canonical values", async () => {
    expect(await service.findCanonicalSlug(Model, {}, "yok")).toBeNull();
    expect(await service.findCanonicalSlug(Model, {}, "iphone-15-kilif")).toBeNull();
    expect(await service.findCanonicalSlug(Model, {}, "")).toBeNull();
  });
});

describe("runPublicReadHandler", () => {
  it("returns the JSON body, null for 404 and throws for errors", async () => {
    const ok = async (req, res) => res.json({ about: { heroTitle: req.query.lang } });
    expect(await service.runPublicReadHandler(ok, { query: { lang: "tr" } })).toEqual({
      about: { heroTitle: "tr" },
    });
    const missing = async (req, res) => res.status(404).json({ message: "yok" });
    expect(await service.runPublicReadHandler(missing)).toBeNull();
    const broken = async (req, res) => res.status(500).json({ message: "boom" });
    await expect(service.runPublicReadHandler(broken)).rejects.toThrow("boom");
  });
});

describe("degraded database", () => {
  it("keeps the store layout up when the database is unreachable", async () => {
    state.dbDown = true;
    const snapshot = await service.getStoreLayoutSnapshot();
    expect(snapshot).toMatchObject({
      maintenanceModeEnabled: false,
      banner: { isEnabled: false },
      degraded: true,
    });
  });

  it("returns undefined content so pages fall back to the browser fetch", async () => {
    state.dbDown = true;
    expect(await service.getContentPageData("about", "tr")).toBeUndefined();
  });
});
