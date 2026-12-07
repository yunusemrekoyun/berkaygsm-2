import { unstable_cache } from "next/cache";
import { connectDB } from "../config/db.js";
import Hero from "../models/Hero.js";
import Category from "../models/Category.js";
import Product from "../models/Product.js";
import SetModel from "../models/Set.js";
import Campaign from "../models/Campaign.js";
import Review from "../models/Review.js";
import "../models/User.js";
import UserDetails from "../models/UserDetails.js";
import { shapeProduct } from "../utils/productHelpers.js";
import { hydrateProductsWithInventory } from "../utils/stockItemHelpers.js";
import {
  fetchActiveDiscounts,
  computeProductDiscountMap,
  mapDiscountsToSets,
  applyDiscount,
} from "../utils/discountHelpers.js";
import {
  DEFAULT_LANG,
  normalizeLang,
  resolveTranslation,
} from "../utils/i18n.js";
import { STOREFRONT_TAGS } from "./storefrontCache.js";
import { categoryShopPath, isObjectIdLike } from "../../lib/categoryUrl.js";

const HOME_REVALIDATE_SECONDS = 60;
const SHOP_REVALIDATE_SECONDS = 300;
const PRODUCT_REVALIDATE_SECONDS = 300;
const CATEGORY_REVALIDATE_SECONDS = 300;
const SETS_REVALIDATE_SECONDS = 300;
const CONTENT_REVALIDATE_SECONDS = 600;
const LAYOUT_REVALIDATE_SECONDS = 300;

function toClientSafe(value) {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value));
}

function resolveId(value) {
  if (!value) return null;
  if (typeof value === "string") return value;
  if (value._id) {
    const resolved =
      typeof value._id.toString === "function"
        ? value._id.toString()
        : value._id;
    if (resolved) return String(resolved);
  }
  if (value.id) {
    const resolved = typeof value.id === "function" ? value.id() : value.id;
    if (resolved) return String(resolved);
  }
  return null;
}

function toPlainMedia(media) {
  return media
    ? {
        url: media.url,
        publicId: media.publicId,
        posterUrl: media.posterUrl || null,
        width: media.width,
        height: media.height,
        format: media.format,
      }
    : null;
}

function formatCategoryTree(categories = [], lang = DEFAULT_LANG) {
  const byId = new Map();

  categories.forEach((category) => {
    const localized = resolveTranslation(category, lang);
    const id = resolveId(category);
    if (!id) return;

    byId.set(id, {
      id,
      name: localized.name,
      slug: localized.slug,
      parent: category.parent ? String(category.parent) : null,
      level: Number(category.level || 0),
      image: toPlainMedia(localized.image || category.image),
      sortOrder: Number(category.sortOrder || 0),
      children: [],
    });
  });

  const roots = [];
  byId.forEach((category) => {
    if (category.parent) {
      const parent = byId.get(category.parent);
      if (parent) {
        parent.children.push(category);
        return;
      }
    }
    roots.push(category);
  });

  const sortChildren = (nodes = []) =>
    nodes
      .sort((a, b) => {
        if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
        return String(a.name || "").localeCompare(String(b.name || ""), "tr");
      })
      .map((node) => ({
        id: node.id,
        name: node.name,
        slug: node.slug,
        parent: node.parent,
        level: node.level,
        image: node.image,
        sortOrder: node.sortOrder,
        children: sortChildren(node.children || []),
      }));

  return sortChildren(roots);
}
function mapCategoryItems(tree = []) {
  return tree.map((node) => ({
    id: node.id,
    title: node.name,
    image: node.image || null,
    to: categoryShopPath(node),
  }));
}

/**
 * Flattens the category tree into a list where every node knows its parent
 * chain (`path`), for slug/id lookups, breadcrumbs and the sitemap.
 */
export function flattenCategoryTree(tree = [], parents = []) {
  const list = [];
  (Array.isArray(tree) ? tree : []).forEach((node) => {
    if (!node?.id) return;
    const entry = {
      id: node.id,
      name: node.name,
      slug: node.slug,
      image: node.image || null,
      parent: node.parent || null,
      path: parents.map(({ id, name, slug }) => ({ id, name, slug })),
    };
    list.push(entry);
    list.push(...flattenCategoryTree(node.children || [], [...parents, entry]));
  });
  return list;
}

function shapeHeroSlide(hero, lang = DEFAULT_LANG, categoriesById = new Map()) {
  const localized = resolveTranslation(hero, lang);
  const id = resolveId(hero);

  let computedLink = "/shop";
  if (hero.target?.type === "CATEGORIES" && hero.target?.categories?.length) {
    const targetId = String(hero.target.categories[0]);
    computedLink = categoryShopPath(categoriesById.get(targetId) || targetId);
  }

  return {
    id,
    title: localized.title,
    subtitle: localized.subtitle,
    buttonText: localized.buttonText || "",
    image: toPlainMedia(localized.image || hero.image),
    video: localized.video
      ? {
          ...toPlainMedia(localized.video),
          duration: localized.video.duration,
        }
      : hero.video
        ? {
            ...toPlainMedia(hero.video),
            duration: hero.video.duration,
          }
        : null,
    computedLink,
    isActive: !!hero.isActive,
    sortOrder: Number(hero.sortOrder || 0),
  };
}

function shapeCampaignPreview(campaign, lang = DEFAULT_LANG) {
  const localized = resolveTranslation(campaign, lang);
  const id = resolveId(campaign);
  const targetType = campaign.target?.type || "PRODUCTS";

  return {
    id,
    name: localized.name,
    description: localized.description || "",
    badge: localized.badge || "",
    ctaText: localized.ctaText || "",
    layout: localized.layout || campaign.layout || "SMALL",
    image: toPlainMedia(localized.image || campaign.image),
    computedLink:
      targetType === "SETS"
        ? `/sets?campaign=${encodeURIComponent(id)}`
        : `/shop?campaign=${encodeURIComponent(id)}`,
    isActive: !!campaign.isActive,
    sortOrder: Number(campaign.sortOrder || 0),
  };
}

function shapeCatalogProductCard(
  product,
  lang = DEFAULT_LANG,
  discount = null,
) {
  const localized = resolveTranslation(product, lang);
  if (product.category && typeof product.category === "object") {
    localized.category = resolveTranslation(product.category, lang);
  }
  const shaped = shapeProduct(localized, { discount });
  return {
    id: shaped.id,
    name: shaped.name,
    slug: shaped.slug,
    price: shaped.price,
    finalPrice: shaped.finalPrice,
    discount: shaped.discount,
    hasDiscount: shaped.hasDiscount,
    images: shaped.images,
    colors: shaped.colors,
    sizes: shaped.sizes,
    showColors: shaped.showColors,
    showSizes: shaped.showSizes,
    category: shaped.category,
    createdAt: shaped.createdAt,
    updatedAt: shaped.updatedAt,
  };
}

function shapeHomeSet(setDoc, lang = DEFAULT_LANG, discountMap = new Map()) {
  const localized = resolveTranslation(setDoc, lang);
  const id = resolveId(setDoc);
  const basePrice = Number(localized.price ?? setDoc.price ?? 0) || 0;
  const { finalPrice, discount } = applyDiscount(
    basePrice,
    discountMap.get(id) || null,
  );

  return {
    id,
    slug: localized.slug || setDoc.slug || id,
    name: localized.name,
    description: localized.description || "",
    price: basePrice,
    finalPrice,
    discount,
    hasDiscount: Boolean(discount) && basePrice !== finalPrice,
    images: localized.images || setDoc.images || [],
    products: (setDoc.products || []).map((entry) => {
      const localizedProduct = entry?.product
        ? resolveTranslation(entry.product, lang)
        : null;
      const localizedCategory =
        localizedProduct?.category &&
        typeof localizedProduct.category === "object"
          ? resolveTranslation(localizedProduct.category, lang)
          : localizedProduct?.category || null;
      return {
        quantity: Number(entry?.quantity || 1),
        product: localizedProduct
          ? {
              id: resolveId(entry.product),
              name: localizedProduct.name,
              slug: localizedProduct.slug,
              category: localizedCategory
                ? {
                    id: resolveId(localizedCategory),
                    name: localizedCategory.name,
                    slug: localizedCategory.slug,
                  }
                : null,
            }
          : null,
      };
    }),
  };
}

async function fetchCategoryTreeData(lang = DEFAULT_LANG) {
  await connectDB();
  const categories = await Category.find()
    .sort({ level: 1, sortOrder: 1, name: 1 })
    .lean();

  return toClientSafe(formatCategoryTree(categories, lang));
}

const getCachedCategoryTree = unstable_cache(
  async (lang = DEFAULT_LANG) => {
    const normalizedLang = normalizeLang(lang);
    return fetchCategoryTreeData(normalizedLang);
  },
  ["storefront-category-tree"],
  {
    revalidate: CATEGORY_REVALIDATE_SECONDS,
    tags: [STOREFRONT_TAGS.catalog],
  },
);
const getCachedHomePageData = unstable_cache(
  async (lang = DEFAULT_LANG) => {
    const normalizedLang = normalizeLang(lang);
    await connectDB();

    const [
      heroes,
      categoryTree,
      products,
      sets,
      campaigns,
      reviews,
      discounts,
    ] = await Promise.all([
      Hero.find({ isActive: true })
        .sort({ sortOrder: 1, createdAt: -1 })
        .lean(),
      getCachedCategoryTree(normalizedLang),
      Product.find({ isActive: true, listedInCatalog: true })
        .sort({ createdAt: -1 })
        .limit(6)
        .populate("category")
        .lean(),
      SetModel.find({ show: true })
        .sort({ createdAt: -1 })
        .populate({
          path: "products.product",
          populate: { path: "category" },
        })
        .lean(),
      Campaign.find({ isActive: true })
        .sort({ sortOrder: 1, createdAt: -1 })
        .limit(4)
        .lean(),
      Review.find({ approved: true })
        .sort({ rating: -1, createdAt: -1 })
        .limit(3)
        .populate([
          { path: "user", select: "firstName lastName email" },
          { path: "product", select: "name slug" },
          { path: "set", select: "name slug" },
        ])
        .lean(),
      fetchActiveDiscounts(),
    ]);

    await hydrateProductsWithInventory(products);

    const setProducts = [];
    sets.forEach((setDoc) => {
      (setDoc.products || []).forEach((entry) => {
        if (entry?.product) setProducts.push(entry.product);
      });
    });
    await hydrateProductsWithInventory(setProducts);

    const productDiscountMap = computeProductDiscountMap(discounts, products);
    const setDiscountMap = mapDiscountsToSets(
      discounts,
      sets.map((setDoc) => resolveId(setDoc)).filter(Boolean),
    );

    const userIds = Array.from(
      new Set(reviews.map((review) => resolveId(review.user)).filter(Boolean)),
    );

    const detailRows =
      userIds.length > 0
        ? await UserDetails.find({ user: { $in: userIds } })
            .select("user avatar")
            .lean()
        : [];

    const avatarsByUser = new Map(
      detailRows
        .filter((detail) => detail.avatar?.url)
        .map((detail) => [
          String(detail.user),
          {
            url: detail.avatar.url,
            publicId: detail.avatar.publicId,
            width: detail.avatar.width,
            height: detail.avatar.height,
            format: detail.avatar.format,
          },
        ]),
    );

    const categoriesById = new Map(
      flattenCategoryTree(categoryTree).map((node) => [node.id, node]),
    );

    return toClientSafe({
      heroes: heroes.map((hero) =>
        shapeHeroSlide(hero, normalizedLang, categoriesById),
      ),
      featuredProducts: products.map((product) => {
        const localized = resolveTranslation(product, normalizedLang);
        if (product.category && typeof product.category === "object") {
          localized.category = resolveTranslation(
            product.category,
            normalizedLang,
          );
        }
        return shapeProduct(localized, {
          discount: productDiscountMap.get(resolveId(product)) || null,
        });
      }),
      sets: sets.map((setDoc) =>
        shapeHomeSet(setDoc, normalizedLang, setDiscountMap),
      ),
      campaigns: campaigns.map((campaign) =>
        shapeCampaignPreview(campaign, normalizedLang),
      ),
      homeReviews: reviews.map((review) => {
        const userId = resolveId(review.user);
        const firstName = review.user?.firstName || "";
        const lastName = review.user?.lastName
          ? ` ${review.user.lastName}`
          : "";

        return {
          name: `${firstName}${lastName}`.trim() || "Müşteri",
          quote: review.body || review.title || "",
          rating: Number(review.rating) || 0,
          avatar: userId ? avatarsByUser.get(userId) || null : null,
        };
      }),
      categoryItems: mapCategoryItems(categoryTree),
    });
  },
  ["storefront-home-page"],
  {
    revalidate: HOME_REVALIDATE_SECONDS,
    tags: [STOREFRONT_TAGS.catalog],
  },
);

// The shop screen filters, sorts and paginates the catalog in the browser, so
// the server hands it the whole active catalog. This is a safety cap well above
// the current size (~100), not a "newest N" cut.
const SHOP_PAGE_MAX_PRODUCTS = 2000;

const getCachedShopPageData = unstable_cache(
  async (lang = DEFAULT_LANG) => {
    const normalizedLang = normalizeLang(lang);
    await connectDB();

    const [categoryTree, products, discounts] = await Promise.all([
      getCachedCategoryTree(normalizedLang),
      Product.find({ isActive: true, listedInCatalog: true })
        .sort({ createdAt: -1, _id: -1 })
        .limit(SHOP_PAGE_MAX_PRODUCTS)
        .populate({
          path: "category",
          select:
            "name slug ancestors image level parent sortOrder translations",
        })
        .lean(),
      fetchActiveDiscounts(),
    ]);

    const productDiscountMap = computeProductDiscountMap(discounts, products);

    return toClientSafe({
      categoryTree,
      products: products.map((product) =>
        shapeCatalogProductCard(
          product,
          normalizedLang,
          productDiscountMap.get(resolveId(product)) || null,
        ),
      ),
    });
  },
  ["storefront-shop-page"],
  { revalidate: SHOP_REVALIDATE_SECONDS, tags: [STOREFRONT_TAGS.catalog] },
);

const getCachedProductPageData = unstable_cache(
  async (slug, lang = DEFAULT_LANG) => {
    const normalizedLang = normalizeLang(lang);
    if (!slug) return null;

    await connectDB();

    const product = await Product.findOne({
      slug,
      isActive: true,
      listedInCatalog: true,
    })
      .populate({
        path: "category",
        select: "name slug ancestors image level parent sortOrder translations",
      })
      .lean();

    if (!product) return null;

    await hydrateProductsWithInventory([product]);
    const discounts = await fetchActiveDiscounts();
    const productDiscountMap = computeProductDiscountMap(discounts, [product]);
    const localizedProduct = resolveTranslation(product, normalizedLang);
    if (product.category && typeof product.category === "object") {
      localizedProduct.category = resolveTranslation(
        product.category,
        normalizedLang,
      );
    }

    const categoryId = resolveId(product.category);
    let similar = [];

    if (categoryId) {
      const relatedProducts = await Product.find({
        _id: { $ne: product._id },
        isActive: true,
        listedInCatalog: true,
        category: categoryId,
      })
        .sort({ createdAt: -1 })
        .limit(8)
        .populate({
          path: "category",
          select:
            "name slug ancestors image level parent sortOrder translations",
        })
        .lean();

      const relatedDiscountMap = computeProductDiscountMap(
        discounts,
        relatedProducts,
      );
      similar = relatedProducts
        .map((relatedProduct) =>
          shapeCatalogProductCard(
            relatedProduct,
            normalizedLang,
            relatedDiscountMap.get(resolveId(relatedProduct)) || null,
          ),
        )
        .filter((item) => item.slug !== localizedProduct.slug)
        .slice(0, 4);
    }

    return toClientSafe({
      product: {
        ...shapeProduct(localizedProduct, {
          discount: productDiscountMap.get(resolveId(product)) || null,
        }),
        sku: product.sku || null,
      },
      similar,
    });
  },
  ["storefront-product-page"],
  { revalidate: PRODUCT_REVALIDATE_SECONDS, tags: [STOREFRONT_TAGS.catalog] },
);

export async function getStorefrontCategoryTree(lang = DEFAULT_LANG) {
  return getCachedCategoryTree(normalizeLang(lang));
}

export async function getHomePageData(lang = DEFAULT_LANG) {
  return getCachedHomePageData(normalizeLang(lang));
}

function productInCategory(product, categoryId) {
  const category = product?.category;
  if (!category || !categoryId) return false;
  const ownId = String(category.id || category._id || category);
  if (ownId === categoryId) return true;
  return (Array.isArray(category.ancestors) ? category.ancestors : []).some(
    (ancestor) => String(ancestor) === categoryId,
  );
}

/**
 * Shop listing data. With `category` (a node from resolveShopCategory) only
 * that category's products (including sub-categories) are returned, so the
 * server-rendered category view lists exactly what it is about.
 */
export async function getShopPageData(
  lang = DEFAULT_LANG,
  { category = null } = {},
) {
  const data = await getCachedShopPageData(normalizeLang(lang));
  if (!category?.id) return { ...data, scope: null };
  return {
    ...data,
    products: (data?.products || []).filter((product) =>
      productInCategory(product, category.id),
    ),
    scope: { categoryId: category.id, categorySlug: category.slug || null },
  };
}

/**
 * Resolves the ?category= value of /shop.
 * - { category }      current slug: render the category view
 * - { redirectTo }    id, other casing or old slug: 308 to the canonical URL
 * - { missing: true } unknown value: 404
 */
export async function resolveShopCategory(param, lang = DEFAULT_LANG) {
  const value = String(param || "").trim();
  if (!value) return {};
  const nodes = flattenCategoryTree(await getStorefrontCategoryTree(lang));
  const lower = value.toLowerCase();

  const bySlug = nodes.find((node) => node.slug === lower);
  if (bySlug) {
    return bySlug.slug === value ? { category: bySlug } : { redirectTo: bySlug };
  }
  if (isObjectIdLike(value)) {
    const byId = nodes.find((node) => node.id === value);
    return byId ? { redirectTo: byId } : { missing: true };
  }

  await connectDB();
  const renamed = await Category.findOne({ previousSlugs: lower })
    .select("_id")
    .lean();
  const target = renamed
    ? nodes.find((node) => node.id === String(renamed._id))
    : null;
  return target ? { redirectTo: target } : { missing: true };
}

/**
 * Canonical slug for a product/set URL that did not match a current slug:
 * - an ObjectId (old id-based links),
 * - the slug in other casing (slugs are stored lower case),
 * - an old slug kept in previousSlugs after a rename.
 * Returns null when nothing visible matches or the value already is canonical.
 */
export async function findCanonicalSlug(Model, visibleFilter, param) {
  const value = String(param || "").trim();
  if (!value) return null;
  await connectDB();

  const pick = (doc) => (doc?.slug && doc.slug !== value ? doc.slug : null);

  if (isObjectIdLike(value)) {
    const byId = await Model.findOne({ ...visibleFilter, _id: value })
      .select("slug")
      .lean();
    if (byId) return pick(byId);
  }

  const lower = value.toLowerCase();
  if (lower !== value) {
    const byCase = await Model.findOne({ ...visibleFilter, slug: lower })
      .select("slug")
      .lean();
    if (byCase) return pick(byCase);
  }

  const renamed = await Model.findOne({ ...visibleFilter, previousSlugs: lower })
    .sort({ updatedAt: -1 })
    .select("slug")
    .lean();
  return pick(renamed);
}

const VISIBLE_PRODUCT = Object.freeze({ isActive: true, listedInCatalog: true });
const VISIBLE_SET = Object.freeze({ show: true });

/** Canonical slug of a visible product for an id, other casing or old slug. */
export async function findRenamedProductSlug(param) {
  return findCanonicalSlug(Product, VISIBLE_PRODUCT, param);
}

/** Canonical slug of a visible set for an id, other casing or old slug. */
export async function findRenamedSetSlug(param) {
  return findCanonicalSlug(SetModel, VISIBLE_SET, param);
}

export async function getProductPageData(slug, lang = DEFAULT_LANG) {
  return getCachedProductPageData(String(slug || ""), normalizeLang(lang));
}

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
  await connectDB();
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
    const { listSets } = await import("../controllers/setController.js");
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
    const { getSet } = await import("../controllers/setController.js");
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
  return getCachedSetPageData(value, normalizeLang(lang));
}

// Content pages: controller module, handler name and response key.
const CONTENT_SOURCES = Object.freeze({
  about: {
    load: () => import("../controllers/aboutController.js"),
    handler: "getAbout",
    key: "about",
  },
  faq: {
    load: () => import("../controllers/faqController.js"),
    handler: "getFaqPublic",
    key: "faq",
  },
  contact: {
    load: () => import("../controllers/contactController.js"),
    handler: "getContact",
    key: "contact",
  },
  terms: {
    load: () => import("../controllers/termsController.js"),
    handler: "getPublicTerms",
    key: "terms",
  },
  privacy: {
    load: () => import("../controllers/privacyController.js"),
    handler: "getPublicPrivacy",
    key: "privacy",
  },
  shippingReturns: {
    load: () => import("../controllers/shippingReturnsController.js"),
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

// ---------------------------------------------------------------------------
// Store layout singletons (read on every storefront request).

export const DEFAULT_ANNOUNCEMENT_BANNER = Object.freeze({
  isEnabled: false,
  text: "",
  bgColor: "#0c4a6e",
  textColor: "#ffffff",
});

const getCachedLayoutSnapshot = unstable_cache(
  async () => {
    await connectDB();
    const [{ default: SiteModeConfig }, { default: AnnouncementBanner }] =
      await Promise.all([
        import("../models/SiteModeConfig.js"),
        import("../models/AnnouncementBanner.js"),
      ]);
    const [siteMode, banner] = await Promise.all([
      SiteModeConfig.findOne().select("maintenanceModeEnabled").lean(),
      AnnouncementBanner.findOne().lean(),
    ]);
    return {
      maintenanceModeEnabled: Boolean(siteMode?.maintenanceModeEnabled),
      banner: banner
        ? {
            isEnabled: Boolean(banner.isEnabled),
            text: String(banner.text || ""),
            bgColor: String(
              banner.bgColor || DEFAULT_ANNOUNCEMENT_BANNER.bgColor,
            ),
            textColor: String(
              banner.textColor || DEFAULT_ANNOUNCEMENT_BANNER.textColor,
            ),
          }
        : { ...DEFAULT_ANNOUNCEMENT_BANNER },
    };
  },
  ["storefront-layout-snapshot"],
  { revalidate: LAYOUT_REVALIDATE_SECONDS, tags: [STOREFRONT_TAGS.layout] },
);

/**
 * Site mode and announcement banner for the store layout. Cached and tagged;
 * a database error degrades to "site open, no banner" instead of taking the
 * whole storefront down.
 */
export async function getStoreLayoutSnapshot() {
  try {
    return await getCachedLayoutSnapshot();
  } catch {
    return {
      maintenanceModeEnabled: false,
      banner: { ...DEFAULT_ANNOUNCEMENT_BANNER },
      degraded: true,
    };
  }
}

// ---------------------------------------------------------------------------
// Sitemap

const getCachedSitemapData = unstable_cache(
  async () => {
    await connectDB();
    const [products, sets, categories] = await Promise.all([
      Product.find({ isActive: true, listedInCatalog: true })
        .select("slug updatedAt category")
        .lean(),
      SetModel.find({ show: true }).select("slug updatedAt").lean(),
      Category.find().select("slug updatedAt ancestors").lean(),
    ]);
    const pick = (docs) =>
      docs
        .filter((doc) => doc?.slug)
        .map((doc) => ({
          slug: doc.slug,
          updatedAt: doc.updatedAt
            ? new Date(doc.updatedAt).toISOString()
            : null,
        }));

    // Only categories that list at least one public product (directly or
    // through a sub-category); empty category pages are not worth indexing.
    const ancestorsById = new Map(
      categories.map((category) => [
        String(category._id),
        (category.ancestors || []).map(String),
      ]),
    );
    const usedCategoryIds = new Set();
    products.forEach((product) => {
      if (!product.category) return;
      const id = String(product.category);
      usedCategoryIds.add(id);
      (ancestorsById.get(id) || []).forEach((ancestor) =>
        usedCategoryIds.add(ancestor),
      );
    });

    return {
      products: pick(products),
      sets: pick(sets),
      categories: pick(
        categories.filter((category) =>
          usedCategoryIds.has(String(category._id)),
        ),
      ),
    };
  },
  ["storefront-sitemap"],
  { revalidate: CATEGORY_REVALIDATE_SECONDS, tags: [STOREFRONT_TAGS.catalog] },
);

/** Public products, visible sets and all categories with their last change. */
export async function getSitemapData() {
  return getCachedSitemapData();
}
