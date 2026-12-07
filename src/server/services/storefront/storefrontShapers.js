// Pure shaping helpers for the server-rendered storefront: category tree,
// hero/campaign/set/product cards, all in client-safe plain objects.
import { shapeProduct } from "../../utils/productHelpers.js";
import { applyDiscount } from "../../utils/discountHelpers.js";
import { DEFAULT_LANG, resolveTranslation } from "../../utils/i18n.js";
import { categoryShopPath } from "../../../lib/categoryUrl.js";

export function toClientSafe(value) {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value));
}

export function resolveId(value) {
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

export function formatCategoryTree(categories = [], lang = DEFAULT_LANG) {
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

export function mapCategoryItems(tree = []) {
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

export function shapeHeroSlide(hero, lang = DEFAULT_LANG, categoriesById = new Map()) {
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

export function shapeCampaignPreview(campaign, lang = DEFAULT_LANG) {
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

export function shapeCatalogProductCard(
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

export function shapeHomeSet(setDoc, lang = DEFAULT_LANG, discountMap = new Map()) {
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

export function productInCategory(product, categoryId) {
  const category = product?.category;
  if (!category || !categoryId) return false;
  const ownId = String(category.id || category._id || category);
  if (ownId === categoryId) return true;
  return (Array.isArray(category.ancestors) ? category.ancestors : []).some(
    (ancestor) => String(ancestor) === categoryId,
  );
}
