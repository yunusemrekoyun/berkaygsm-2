/**
 * Builds a priced order draft from a checkout cart: loads products and sets,
 * applies discounts, stacked discounts and coupons, checks stock and works
 * out shipping and totals. Nothing is written to the database here.
 */
import mongoose from "mongoose";
import Product from "../../models/Product.js";
import SetModel from "../../models/Set.js";
import ShippingConfig from "../../models/ShippingConfig.js";
import {
  normalizeCouponCodeInput,
  resolveCouponOrderContext,
} from "../../utils/couponEngine.js";
import {
  fetchActiveDiscounts,
  computeProductDiscountMap,
  mapDiscountsToSets,
} from "../../utils/discountHelpers.js";
import { hydrateProductsWithInventory } from "../../utils/stockItemHelpers.js";
import { calculateCartPricing } from "../../../utils/pricingEngine.js";
import { getStackedDiscountConfig } from "../stackedDiscountService.js";
import {
  buildPricingLineFromProduct,
  buildPricingLineFromSet,
} from "../../utils/pricingLineHelpers.js";
import {
  PAYMENT_CURRENCY,
  fail,
  makeVariantKey,
  roundCurrency,
} from "./orderCommon.js";
import {
  ensureProductLoaded,
  resolveAddressSnapshot,
  resolveCatalogVariant,
  sanitizeCheckoutItemsInput,
  summarizeOrderItems,
  validateSetSelections,
} from "./orderCartInput.js";
import { validateCombinedTrackedStock } from "./orderStockAccounting.js";

/**
 * A deactivated product (storefront 404) cannot be bought, even from a cart
 * kept in the browser. Unlisted products stay buyable: they can be set parts.
 */
function assertProductOnSale(product) {
  if (product?.isActive === false) {
    fail(409, `Ürün artık satışta değil: ${product.name || product._id}`, {
      productId: String(product._id),
    });
  }
}

export async function buildOrderPreparation({
  userId,
  addressId,
  addressSnapshot = null,
  items = [],
  couponCode = null,
  reservedStockEntries = [],
  validateStock = true,
}) {
  if (!Array.isArray(items) || items.length === 0) {
    fail(400, "Sepet boş");
  }
  if (!addressSnapshot && !mongoose.Types.ObjectId.isValid(addressId)) {
    fail(400, "Geçersiz adres id");
  }

  const normalizedItems = sanitizeCheckoutItemsInput(items);
  if (!normalizedItems.length) {
    fail(400, "Sepet boş");
  }

  const addressSnap = await resolveAddressSnapshot({
    userId,
    addressId,
    fallbackSnapshot: addressSnapshot,
  });

  const productLineIds = normalizedItems
    .filter(
      (x) => x.kind === "product" && mongoose.Types.ObjectId.isValid(x.id)
    )
    .map((x) => x.id);

  const setIds = normalizedItems
    .filter(
      (x) => x.kind === "set" && mongoose.Types.ObjectId.isValid(x.id)
    )
    .map((x) => x.id);

  const selectionProductIds = [];
  for (const item of normalizedItems) {
    if (item.kind !== "set") continue;
    if (!Array.isArray(item.selections) || item.selections.length === 0) {
      fail(400, "Set seçimleri zorunlu");
    }
    for (const sel of item.selections) {
      if (!mongoose.Types.ObjectId.isValid(sel.productId)) {
        fail(400, "Geçersiz seçim productId");
      }
      selectionProductIds.push(sel.productId);
    }
  }

  const allProductIds = Array.from(
    new Set([...productLineIds, ...selectionProductIds])
  );

  const [products, sets] = await Promise.all([
    allProductIds.length
      ? Product.find({ _id: { $in: allProductIds } }).populate("category")
      : [],
    setIds.length
      ? SetModel.find({ _id: { $in: setIds } })
          .populate("products.product")
          .populate("category")
      : [],
  ]);

  const productStockMap = await hydrateProductsWithInventory(products);

  const pMap = new Map(products.map((p) => [String(p._id), p]));
  const sMap = new Map(sets.map((s) => [String(s._id), s]));

  const activeDiscounts = await fetchActiveDiscounts();
  const productDiscountMap =
    activeDiscounts.length && products.length
      ? computeProductDiscountMap(activeDiscounts, products)
      : new Map();
  const setDiscountMap =
    activeDiscounts.length && sets.length
      ? mapDiscountsToSets(
          activeDiscounts,
          sets.map((set) => set._id)
        )
      : new Map();

  const orderItems = [];
  const pricingLines = [];
  const catalogNeedMap = new Map();
  const setNeedMap = new Map();

  for (const raw of normalizedItems) {
    const qty = Math.max(1, Number(raw.qty || 1));
    if (raw.kind === "product") {
      const p = await ensureProductLoaded(pMap, raw.id);
      if (!p)
        fail(404, "Ürün bulunamadı: " + raw.id, { productId: raw.id });
      assertProductOnSale(p);

      if (!Array.isArray(p.inventory) || p.inventory.length === 0) {
        fail(409, "Ürün için stok kaydı bulunamadı", {
          productId: String(p._id),
        });
      }

      const discount = productDiscountMap.get(String(p._id)) || null;

      const variantInfo = resolveCatalogVariant(p, raw);
      if (variantInfo.status === "missing") {
        fail(400, "Ürün için varyant seçimi gerekli", {
          productId: String(p._id),
        });
      }
      if (variantInfo.status === "invalid") {
        fail(400, "Ürün için bu varyant mevcut değil", {
          productId: String(p._id),
          variant: variantInfo.variant,
        });
      }

      if (
        typeof variantInfo.index === "number" &&
        variantInfo.index >= 0 &&
        variantInfo.key
      ) {
        const pid = String(p._id);
        if (!catalogNeedMap.has(pid)) catalogNeedMap.set(pid, new Map());
        const bucket = catalogNeedMap.get(pid);
        const entry = bucket.get(variantInfo.key) || {
          qty: 0,
          index: variantInfo.index,
          variant: variantInfo.variant,
        };
        entry.qty += qty;
        bucket.set(variantInfo.key, entry);
      }

      const lineId = `line-${orderItems.length}`;
      orderItems.push({
        lineId,
        kind: "product",
        ref: p._id,
        name: p.name,
        unitPrice: roundCurrency(Number(p.price || 0)),
        originalUnitPrice: roundCurrency(Number(p.price || 0)),
        qty,
        image: p.images?.[0]?.url || "",
        selections: [],
        variant: variantInfo.variant,
        pricing: null,
      });
      pricingLines.push(
        buildPricingLineFromProduct({
          product: p,
          qty,
          discount,
          extra: { lineId },
        })
      );
    } else if (raw.kind === "set") {
      const s = sMap.get(String(raw.id));
      if (!s) fail(404, "Set bulunamadı: " + raw.id, { setId: raw.id });
      if (s.show === false) {
        fail(409, `Set artık satışta değil: ${s.name || s._id}`, { setId: String(s._id) });
      }

      const rawSelections = Array.isArray(raw.selections)
        ? raw.selections
        : [];
      if (rawSelections.length === 0) {
        fail(400, "Set seçimleri zorunlu");
      }

      const discount = setDiscountMap.get(String(s._id)) || null;

      const normalizedSelections = validateSetSelections(
        s,
        rawSelections
      ).map((selection) => ({
        productId: String(selection.productId),
        color: selection.color ?? null,
        size: selection.size ?? null,
        attribute: selection.attribute ?? null,
        qtyInSet: selection.qtyInSet,
      }));

      for (const sel of normalizedSelections) {
        const component =
          pMap.get(sel.productId) ||
          (s.products || [])
            .map((entry) => entry?.product)
            .find((product) => String(product?._id || "") === sel.productId) ||
          null;
        if (component) assertProductOnSale(component);
      }

      const multiplier = qty;
      for (const sel of normalizedSelections) {
        const pid = sel.productId;
        if (!setNeedMap.has(pid)) setNeedMap.set(pid, new Map());
        const vkey = makeVariantKey(sel);
        const current = setNeedMap.get(pid).get(vkey) || 0;
        setNeedMap.get(pid).set(vkey, current + sel.qtyInSet * multiplier);
      }

      const lineId = `line-${orderItems.length}`;
      orderItems.push({
        lineId,
        kind: "set",
        ref: s._id,
        name: s.name,
        unitPrice: roundCurrency(Number(s.price || 0)),
        originalUnitPrice: roundCurrency(Number(s.price || 0)),
        qty,
        image: s.images?.[0]?.url || "",
        selections: normalizedSelections,
        pricing: null,
      });
      pricingLines.push(
        buildPricingLineFromSet({
          setDoc: s,
          qty,
          discount,
          extra: { lineId },
        })
      );
    } else {
      fail(400, "Geçersiz ürün tipi");
    }
  }

  if (validateStock) {
    await validateCombinedTrackedStock({
      productMap: pMap,
      productStockMap,
      catalogNeedMap,
      setNeedMap,
      reservedStockEntries,
    });
  }

  let couponSummary = null;
  let couponContext = null;
  let couponDoc = null;
  const normalizedCoupon = couponCode
    ? normalizeCouponCodeInput(couponCode)
    : null;
  if (normalizedCoupon) {
    const resolvedCoupon = await resolveCouponOrderContext({
      userId,
      couponCode: normalizedCoupon,
    });
    couponContext = resolvedCoupon.context;
    couponDoc = resolvedCoupon.coupon;
  }

  const stackedDiscount = await getStackedDiscountConfig();
  const pricing = calculateCartPricing({
    lines: pricingLines,
    stackedDiscount,
    coupon: couponDoc,
  });

  if (normalizedCoupon && (!pricing.coupon?.applicable || pricing.coupon.discountAmount <= 0)) {
    if (
      Number(pricing.coupon?.eligibleSubtotal || 0) <
      Number(pricing.coupon?.minSubtotal || 0)
    ) {
      fail(400, `Kupon için minimum ara toplam ${pricing.coupon.minSubtotal} olmalı`, {
        reason: "minSubtotal",
        minSubtotal: pricing.coupon.minSubtotal,
        eligibleSubtotal: pricing.coupon.eligibleSubtotal || 0,
      });
    }
    fail(400, "Kupon bu sepet için uygulanamıyor", {
      reason: "notApplicable",
      eligibleSubtotal: pricing.coupon?.eligibleSubtotal || 0,
    });
  }

  const pricedLineMap = new Map(
    (pricing.lines || []).map((line) => [String(line.lineId), line])
  );

  orderItems.forEach((item) => {
    const pricedLine = pricedLineMap.get(String(item.lineId || ""));
    if (!pricedLine) return;
    item.unitPrice = roundCurrency(pricedLine.unitPriceBeforeCoupon);
    item.originalUnitPrice = roundCurrency(pricedLine.baseUnitPrice);
    item.pricing = {
      baseUnitPrice: roundCurrency(pricedLine.baseUnitPrice),
      standard: pricedLine.standardDiscount
        ? {
            discountId: pricedLine.standardDiscount.id || null,
            name: pricedLine.standardDiscount.name || "",
            percentage: pricedLine.standardDiscount.percentage || 0,
            amount: roundCurrency(pricedLine.standardDiscountAmount || 0),
            removedBy: pricedLine.standardDiscountRemovedBy || null,
          }
        : null,
      stacked: pricing.stacked
        ? {
            stackedDiscountId: pricing.stacked.id || null,
            percentage: pricedLine.stackedDiscountApplied
              ? pricedLine.stackedDiscountTier?.percentage || 0
              : 0,
            quantity: pricedLine.stackedDiscountApplied
              ? pricedLine.stackedDiscountTier?.quantity || 0
              : 0,
            amount: roundCurrency(pricedLine.stackedDiscountAmount || 0),
            disabledByCoupon: pricing.stacked.disabledByCoupon === true,
          }
        : null,
      coupon: pricing.coupon?.applicable
        ? {
            code: pricing.coupon.code || null,
            percentage: pricing.coupon.percentage || 0,
            amount: roundCurrency(pricedLine.couponDiscountAmount || 0),
          }
        : null,
    };
    delete item.lineId;
  });

  const subtotal = roundCurrency(Number(pricing.subtotalBeforeCoupon || 0));
  const couponDiscountAmount = roundCurrency(
    Number(pricing.coupon?.discountAmount || 0)
  );

  if (pricing.coupon?.applicable) {
    couponSummary = {
      couponId: couponContext?.couponId || null,
      assignmentId: couponContext?.assignmentId || null,
      code: pricing.coupon.code,
      percentage: pricing.coupon.percentage || 0,
      minSubtotal: pricing.coupon.minSubtotal || 0,
      eligibleSubtotal: pricing.coupon.eligibleSubtotal || 0,
      template: pricing.coupon.template || null,
      audience: pricing.coupon.audience || null,
      discountAmount: couponDiscountAmount,
    };
  }

  const shippingConfig = await ShippingConfig.getSingleton();
  const threshold = Number(shippingConfig?.freeThreshold || 0);
  const feeRaw = Number(shippingConfig?.fee || 0);
  const shipping = subtotal >= threshold ? 0 : Math.max(0, feeRaw);
  const shippingName = shippingConfig?.name || "Standart Kargo";
  const total = roundCurrency(
    Math.max(0, subtotal - couponDiscountAmount) + shipping
  );

  const pricingSummary = {
    baseSubtotal: roundCurrency(Number(pricing.baseSubtotal || 0)),
    standardDiscountAmount: roundCurrency(
      Number(pricing.standardDiscountAmount || 0)
    ),
    stackedDiscountAmount: roundCurrency(
      Number(pricing.stackedDiscountAmount || 0)
    ),
    couponDiscountAmount,
    stacked: pricing.stacked
      ? {
          stackedDiscountId: pricing.stacked.id || null,
          quantity: pricing.stacked.quantity || 0,
          eligibleQuantity: pricing.stacked.eligibleQuantity || 0,
          percentage: pricing.stacked.percentage || 0,
          eligibleSubtotal: pricing.stacked.eligibleSubtotal || 0,
          discountAmount: pricing.stacked.discountAmount || 0,
          allowCouponStacking: pricing.stacked.allowCouponStacking !== false,
          allowDiscountStacking:
            pricing.stacked.allowDiscountStacking !== false,
          disabledByCoupon: pricing.stacked.disabledByCoupon === true,
        }
      : null,
  };

  const summary = {
    items: summarizeOrderItems(orderItems),
    subtotal,
    baseSubtotal: pricingSummary.baseSubtotal,
    standardDiscountAmount: pricingSummary.standardDiscountAmount,
    stackedDiscountAmount: pricingSummary.stackedDiscountAmount,
    shipping,
    shippingName,
    discountAmount: couponDiscountAmount,
    total,
    coupon: couponSummary,
    pricing: pricingSummary,
    currency: PAYMENT_CURRENCY,
  };

  return {
    summary,
    details: {
      userId,
      addressSnap,
      orderItems,
      subtotal,
      shipping,
      shippingName,
      total,
      couponSummary,
      couponContext,
      pricingSummary,
      catalogNeedMap,
      setNeedMap,
      productMap: pMap,
      setMap: sMap,
      productStockMap,
    },
    normalizedItems,
  };
}
