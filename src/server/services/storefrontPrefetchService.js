import { unstable_cache } from "next/cache";
import { connectDBForRead } from "../config/db.js";
import Hero from "../models/Hero.js";
import Category from "../models/Category.js";
import Product from "../models/Product.js";
import SetModel from "../models/Set.js";
import { filterSellableSets, hasInactiveComponent } from "./products/setAvailability.js";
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
} from "../utils/discountHelpers.js";
import {
  DEFAULT_LANG,
  normalizeLang,
  resolveTranslation,
} from "../utils/i18n.js";
import { STOREFRONT_TAGS } from "./storefrontCache.js";
import { isObjectIdLike } from "../../lib/categoryUrl.js";
import {
  flattenCategoryTree,
  formatCategoryTree,
  mapCategoryItems,
  productInCategory,
  resolveId,
  shapeCampaignPreview,
  shapeCatalogProductCard,
  shapeHeroSlide,
  shapeHomeSet,
  toClientSafe,
} from "./storefront/storefrontShapers.js";

// Shaping helpers and the controller-backed reads (sets, content pages) live
// in ./storefront/; re-exported so pages keep importing from this module.
export { flattenCategoryTree } from "./storefront/storefrontShapers.js";
export {
  CONTENT_PAGE_KINDS,
  getContentPageData,
  getSetPageData,
  getSetsPageData,
  runPublicReadHandler,
} from "./storefront/storefrontControllerReads.js";

const HOME_REVALIDATE_SECONDS = 60;
const SHOP_REVALIDATE_SECONDS = 300;
const PRODUCT_REVALIDATE_SECONDS = 300;
const CATEGORY_REVALIDATE_SECONDS = 300;
const LAYOUT_REVALIDATE_SECONDS = 300;

async function fetchCategoryTreeData(lang = DEFAULT_LANG) {
  await connectDBForRead();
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
    await connectDBForRead();

    const [
      heroes,
      categoryTree,
      products,
      allSets,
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

    // Sets with a deactivated component cannot be bought; hide them.
    const sets = filterSellableSets(allSets);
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
    await connectDBForRead();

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

    await connectDBForRead();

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

  await connectDBForRead();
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
  await connectDBForRead();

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

/**
 * Canonical slug of a sellable set for an id, other casing or old slug. A set
 * hidden by a deactivated component gets no redirect, so the link is a plain
 * 404 instead of a permanent redirect to one.
 */
export async function findRenamedSetSlug(param) {
  const slug = await findCanonicalSlug(SetModel, VISIBLE_SET, param);
  if (!slug) return null;
  const set = await SetModel.findOne({ ...VISIBLE_SET, slug })
    .select("products.product")
    .populate({ path: "products.product", select: "isActive" })
    .lean();
  return set && !hasInactiveComponent(set) ? slug : null;
}

export async function getProductPageData(slug, lang = DEFAULT_LANG) {
  const value = String(slug || "");
  // Product.slug is `lowercase: true`, so Mongoose would lowercase the filter
  // and match other casing too. Answer null instead: the page then redirects
  // (308) to the canonical slug through findRenamedProductSlug, and no cache
  // entry is made per casing.
  if (value !== value.toLowerCase()) return null;
  return getCachedProductPageData(value, normalizeLang(lang));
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
    await connectDBForRead();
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
    await connectDBForRead();
    const [products, sets, categories] = await Promise.all([
      Product.find({ isActive: true, listedInCatalog: true })
        .select("slug updatedAt category")
        .lean(),
      SetModel.find({ show: true })
        .select("slug updatedAt products.product")
        .populate({ path: "products.product", select: "isActive" })
        .lean()
        .then(filterSellableSets),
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
