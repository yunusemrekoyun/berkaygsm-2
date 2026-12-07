// Product response shape: localized fields, translations, discount meta and
// the admin-only inventory fields.
import { hydrateProductsWithInventory } from "../../utils/stockItemHelpers.js";
import {
  fetchActiveDiscounts,
  computeProductDiscountMap,
  applyDiscount,
} from "../../utils/discountHelpers.js";
import {
  resolveTranslation,
  composeResponseTranslations,
} from "../../utils/i18n.js";
import { normalizeArray } from "./productInput.js";
import { annotateProductsWithSetUsage } from "./productSetUsageService.js";

export function buildProductTrTranslation(doc) {
  const plain = typeof doc.toObject === "function" ? doc.toObject() : doc;
  return {
    name: plain.name ?? "",
    description: plain.description ?? "",
    careInstructions: plain.careInstructions ?? "",
    details: Array.isArray(plain.details) ? [...plain.details] : [],
    customAttribute: plain.customAttribute
      ? {
          title: plain.customAttribute.title ?? "",
          values: Array.isArray(plain.customAttribute.values)
            ? [...plain.customAttribute.values]
            : [],
        }
      : { title: "", values: [] },
  };
}

export function applyProductTrTranslation(doc, translation = {}) {
  if (!translation || typeof translation !== "object") return;
  if (translation.name !== undefined) {
    doc.name = String(translation.name).trim();
  }
  if (translation.description !== undefined) {
    doc.description = translation.description ?? "";
  }
  if (translation.careInstructions !== undefined) {
    doc.careInstructions = translation.careInstructions ?? "";
  }
  if (translation.details !== undefined) {
    doc.details = normalizeArray(translation.details);
  }
  if (translation.customAttribute && typeof translation.customAttribute === "object") {
    const target = doc.customAttribute || {};
    if (translation.customAttribute.title !== undefined) {
      target.title = String(translation.customAttribute.title || "").trim();
    }
    if (translation.customAttribute.values !== undefined) {
      target.values = normalizeArray(translation.customAttribute.values);
    }
    doc.customAttribute = target;
  }
}

export function resolveDocId(doc) {
  if (!doc) return null;
  if (typeof doc === "string") return doc;
  if (doc._id) {
    const val =
      typeof doc._id.toString === "function" ? doc._id.toString() : doc._id;
    if (val) return String(val);
  }
  if (doc.id) {
    const val = typeof doc.id === "function" ? doc.id() : doc.id;
    if (val) return String(val);
  }
  return null;
}

function attachDiscountMeta(target, sourceDoc, discount) {
  const basePrice = Number(target.price ?? sourceDoc?.price ?? 0) || 0;
  const { finalPrice, discount: normalized } = applyDiscount(
    basePrice,
    discount || null
  );
  target.price = basePrice;
  target.finalPrice = finalPrice;
  target.discount = normalized;
  target.hasDiscount = Boolean(normalized) && basePrice !== finalPrice;
}

export async function buildProductDiscountMap(products = []) {
  if (!products?.length) return new Map();
  const activeDiscounts = await fetchActiveDiscounts();
  if (!activeDiscounts.length) return new Map();
  return computeProductDiscountMap(activeDiscounts, products);
}

export function stripInternalInventoryFields(presented) {
  if (Array.isArray(presented.inventory)) {
    presented.inventory = presented.inventory.map(({ stockItemId, sku, note, ...pub }) => pub);
  }
  delete presented.__v;
  return presented;
}

export function presentProduct(
  doc,
  lang,
  discount = null,
  { includeTranslations = true } = {}
) {
  const localized = resolveTranslation(doc, lang);
  const resolvedId =
    localized?.id ||
    localized?._id ||
    doc?._id?.toString?.() ||
    doc?.id?.toString?.() ||
    null;
  if (resolvedId) {
    const idStr = String(resolvedId);
    localized.id = idStr;
    localized._id = idStr;
  }
  attachDiscountMeta(localized, doc, discount);
  if (doc.category && typeof doc.category === "object") {
    localized.category = resolveTranslation(doc.category, lang);
    if (!includeTranslations && localized.category?.translations) {
      delete localized.category.translations;
    }
  }
  if (includeTranslations) {
    localized.translations = composeResponseTranslations(
      doc,
      buildProductTrTranslation
    );
  } else if (localized.translations) {
    delete localized.translations;
  }
  return localized;
}

/**
 * Full single-product view (inventory, set usage, active discount) for a
 * product document whose category is already populated.
 */
export async function presentProductDetail(product, lang) {
  await hydrateProductsWithInventory([product]);
  await annotateProductsWithSetUsage([product]);
  const discountMap = await buildProductDiscountMap([product]);
  const discount = discountMap.get(resolveDocId(product)) || null;
  return presentProduct(product, lang, discount);
}

/** Same as presentProductDetail for a just-saved product (populates category). */
export async function presentSavedProduct(doc, lang) {
  const populated = await doc.populate("category");
  return presentProductDetail(populated, lang);
}
