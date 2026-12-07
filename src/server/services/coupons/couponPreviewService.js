// Cart preview for POST /coupons/apply: prices the posted cart lines the same
// way checkout does and returns the coupon part of the pricing.
import mongoose from "mongoose";
import Product from "../../models/Product.js";
import ProductSet from "../../models/Set.js";
import { resolveCouponOrderContext } from "../../utils/couponEngine.js";
import {
  fetchActiveDiscounts,
  computeProductDiscountMap,
  mapDiscountsToSets,
} from "../../utils/discountHelpers.js";
import { getStackedDiscountConfig } from "../stackedDiscountService.js";
import { calculateCartPricing } from "../../../utils/pricingEngine.js";
import {
  buildPricingLineFromProduct,
  buildPricingLineFromSet,
} from "../../utils/pricingLineHelpers.js";

export function normalizePreviewItems(rawItems = [], fallbackSubtotal = 0) {
  const lines = [];
  const source = Array.isArray(rawItems) ? rawItems : [];

  for (const item of source) {
    if (!item || typeof item !== "object") continue;
    const kindRaw = String(
      item.kind || (item.setId ? "set" : "product")
    ).toLowerCase();
    const kind = kindRaw === "set" ? "set" : "product";
    const ref =
      item.ref ||
      item.id ||
      item._id ||
      item.productId ||
      item.setId ||
      item.product?._id ||
      item.set?._id;
    if (!ref) continue;

    const qty = Math.max(
      1,
      Number(item.qty ?? item.quantity ?? item.count ?? item.amount ?? 1) || 1
    );
    const unitPrice = Math.max(
      0,
      Number(item.unitPrice ?? item.price ?? item.finalPrice ?? 0) || 0
    );

    lines.push({
      kind,
      ref: String(ref),
      qty,
      unitPrice,
    });
  }

  if (!lines.length && Number(fallbackSubtotal || 0) > 0) {
    lines.push({
      kind: "product",
      ref: "preview-subtotal",
      qty: 1,
      unitPrice: Number(fallbackSubtotal || 0),
    });
  }

  return lines;
}

async function buildPreviewPricingLines(lines = []) {
  const productIds = Array.from(
    new Set(
      lines
        .filter((line) => line.kind === "product")
        .map((line) => String(line.ref || ""))
        .filter((id) => mongoose.Types.ObjectId.isValid(id))
    )
  );
  const setIds = Array.from(
    new Set(
      lines
        .filter((line) => line.kind === "set")
        .map((line) => String(line.ref || ""))
        .filter((id) => mongoose.Types.ObjectId.isValid(id))
    )
  );

  const [products, sets, activeDiscounts, stackedDiscount] = await Promise.all([
    productIds.length
      ? Product.find({ _id: { $in: productIds } }).populate("category")
      : [],
    setIds.length ? ProductSet.find({ _id: { $in: setIds } }) : [],
    fetchActiveDiscounts(),
    getStackedDiscountConfig(),
  ]);

  const productMap = new Map(products.map((product) => [String(product._id), product]));
  const setMap = new Map(sets.map((setDoc) => [String(setDoc._id), setDoc]));
  const productDiscountMap =
    products.length && activeDiscounts.length
      ? computeProductDiscountMap(activeDiscounts, products)
      : new Map();
  const setDiscountMap =
    sets.length && activeDiscounts.length
      ? mapDiscountsToSets(activeDiscounts, sets.map((setDoc) => setDoc._id))
      : new Map();

  return {
    stackedDiscount,
    lines: lines
      .map((line) => {
        if (line.kind === "set") {
          const setDoc = setMap.get(String(line.ref));
          if (!setDoc) return null;
          return buildPricingLineFromSet({
            setDoc,
            qty: line.qty,
            discount: setDiscountMap.get(String(setDoc._id)) || null,
          });
        }

        const product = productMap.get(String(line.ref));
        if (!product) return null;
        return buildPricingLineFromProduct({
          product,
          qty: line.qty,
          discount: productDiscountMap.get(String(product._id)) || null,
        });
      })
      .filter(Boolean),
  };
}

/**
 * Prices the preview cart with the coupon. `code` must already be normalized.
 * Throws the coupon engine's errors (with status/details) for unusable coupons.
 */
export async function previewCouponPricing({ userId, code, items = [], subtotal = 0 }) {
  const orderItems = normalizePreviewItems(items, subtotal);
  const { coupon } = await resolveCouponOrderContext({
    userId,
    couponCode: code,
  });
  const { lines: pricingLines, stackedDiscount } = await buildPreviewPricingLines(
    orderItems
  );
  return calculateCartPricing({
    lines: pricingLines,
    stackedDiscount,
    coupon,
  });
}
