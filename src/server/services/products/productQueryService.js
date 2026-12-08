// Product reads: lookup by id or slug, category resolution and the paginated
// GET /products listing.
import Product from "../../models/Product.js";
import Category from "../../models/Category.js";
import { hydrateProductsWithInventory } from "../../utils/stockItemHelpers.js";
import { isId } from "./productInput.js";
import { annotateProductsWithSetUsage } from "./productSetUsageService.js";
import {
  buildProductDiscountMap,
  presentProduct,
  resolveDocId,
  stripInternalInventoryFields,
} from "./productPresenter.js";

// Page size cap for GET /products. Callers that need the whole catalog
// (shop search / sale mode) walk the pages, see productApi.listAll.
export const MAX_LIST_LIMIT = 100;

export async function resolveCategory(category) {
  if (!category) return null;
  const filter = isId(category) ? { _id: category } : { slug: category };
  const doc = await Category.findOne(filter);
  if (!doc) {
    const err = new Error("Kategori bulunamadı");
    err.status = 404;
    throw err;
  }
  return doc;
}

/** Product document by ObjectId or slug, optionally with a populated path. */
export function findProductByIdOrSlug(idOrSlug, { populate = null } = {}) {
  const query = isId(idOrSlug)
    ? Product.findById(idOrSlug)
    : Product.findOne({ slug: idOrSlug });
  return populate ? query.populate(populate) : query;
}

/**
 * One page of products, newest first. Card view skips inventory, set usage
 * and translations; non-admins never see internal inventory fields.
 */
export async function listProductsPage({
  lang,
  page,
  limit,
  searchCondition,
  includeHidden,
  category,
  isCardView,
  isAdmin,
}) {
  const filter = {};
  if (searchCondition) filter.name = searchCondition;
  if (!includeHidden)
    Object.assign(filter, { isActive: true, listedInCatalog: true });
  if (category) {
    const c = await resolveCategory(category);
    filter.category = c._id;
  }

  const [items, total] = await Promise.all([
    Product.find(filter)
      // _id breaks createdAt ties so pages never overlap or skip items.
      .sort({ createdAt: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate({
        path: "category",
        select: "name slug ancestors translations",
      })
      .lean(),
    Product.countDocuments(filter),
  ]);

  if (!isCardView) {
    await hydrateProductsWithInventory(items);
    await annotateProductsWithSetUsage(items);
  }
  const discountMap = await buildProductDiscountMap(items);

  return {
    products: items.map((item) => {
      const presented = presentProduct(item, lang, discountMap.get(resolveDocId(item)) || null, {
        includeTranslations: !isCardView,
      });
      return isAdmin ? presented : stripInternalInventoryFields(presented);
    }),
    pagination: {
      page,
      limit,
      total,
      pages: Math.max(1, Math.ceil(total / limit)),
    },
  };
}
