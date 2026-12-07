/**
 * Turns a prepared order draft into an Order document: deducts stock,
 * builds the payment and accounting snapshot, consumes the coupon and syncs
 * print jobs. Used by the Paynet payment processor.
 */
import crypto from "crypto";
import mongoose from "mongoose";
import Order from "../../models/Order.js";
import StockItem from "../../models/StockItem.js";
import PrintJob from "../../models/PrintJob.js";
import {
  consumeCouponAfterSuccess,
  restoreCouponAfterReversal,
} from "../../utils/couponEngine.js";
import { syncPrintJobsForOrder } from "../printJobService.js";
import { maybeCreateLowStockNotification } from "../adminNotificationService.js";
import { buildOrderStockUsageEntries } from "../../utils/orderAccounting.js";
import {
  DEFAULT_INVOICE_IDENTITY_NUMBER,
  DEFAULT_INVOICE_TAX_OFFICE,
  DEFAULT_INVOICE_TYPE,
  PAYMENT_CURRENCY,
  decodeVariantKey,
  fail,
  variantKeyOf,
} from "./orderCommon.js";
import {
  buildStockUsageSnapshot,
  hydrateMissingProductStockBuckets,
  restoreStockUsageSnapshot,
} from "./orderStockAccounting.js";

function generateOrderNumber() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  const rand = crypto.randomBytes(3).toString("hex").toUpperCase();
  return `AYY-${y}${m}${d}-${rand}`;
}

async function createOrderNumber() {
  for (let i = 0; i < 6; i += 1) {
    const candidate = generateOrderNumber();
    const exists = await Order.exists({ orderNumber: candidate });
    if (!exists) return candidate;
  }
  throw new Error("Benzersiz sipariş numarası üretilemedi");
}

function normalizeInvoiceIdentityNumber(value) {
  const digits = String(value || "").replace(/\D+/g, "");
  return digits.length === 11 ? digits : DEFAULT_INVOICE_IDENTITY_NUMBER;
}

function normalizeInvoiceSnapshot(snapshot = null) {
  const source = snapshot && typeof snapshot === "object" ? snapshot : {};
  return {
    identityNumber: normalizeInvoiceIdentityNumber(source.identityNumber),
    type: String(source.type || DEFAULT_INVOICE_TYPE).trim() || DEFAULT_INVOICE_TYPE,
    taxOffice:
      String(source.taxOffice || DEFAULT_INVOICE_TAX_OFFICE).trim() ||
      DEFAULT_INVOICE_TAX_OFFICE,
  };
}

async function rollbackCreatedOrderArtifacts(orderId) {
  if (!mongoose.Types.ObjectId.isValid(orderId)) return;
  await Promise.all([
    PrintJob.deleteMany({ order: orderId }),
    Order.deleteOne({ _id: orderId }),
  ]);
}

export async function syncOrderPrintJobsSafely(order, options = {}) {
  try {
    return await syncPrintJobsForOrder(order, options);
  } catch (error) {
    console.error("Failed to sync print jobs for order", {
      orderId: order?._id?.toString?.() || "",
      error: error?.message || error,
    });
    return null;
  }
}

export async function finalizeOrder(prepared, options = {}) {
  const {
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
    productMap,
    productStockMap,
  } = prepared;

  if (!orderItems || orderItems.length === 0) {
    fail(400, "Sepet boş");
  }

  const orderNumber = options.orderNumber || (await createOrderNumber());
  const applyStockDeductions = options.applyStockDeductions !== false;
  const providedStockUsageEntries = Array.isArray(options.stockUsageEntries)
    ? buildOrderStockUsageEntries({
        accounting: { stockUsage: options.stockUsageEntries },
      })
    : [];
  const orderNote =
    typeof options.note === "string" ? options.note.trim() : "";
  const session = options.session || null;

  const stockUsage = new Map();

  if (applyStockDeductions) {
    const requiredProductIds = Array.from(
      new Set([
        ...catalogNeedMap.keys(),
        ...setNeedMap.keys(),
      ].map((id) => String(id || "").trim()).filter(Boolean))
    );
    await hydrateMissingProductStockBuckets(productStockMap, requiredProductIds);
  }

  async function ensureStockBucketForProduct(productId) {
    const pid = String(productId || "").trim();
    if (!pid) return null;

    const existingBucket = productStockMap?.get(pid);
    if (existingBucket?.itemMap instanceof Map) {
      return existingBucket;
    }

    const rowsQuery = StockItem.find({
      ownerModel: "Product",
      owner: pid,
      isActive: true,
    });
    if (session) rowsQuery.session(session);
    const rows = await rowsQuery.lean();

    if (rows.length) {
      const bucket = { items: [], itemMap: new Map() };
      rows.forEach((row) => {
        bucket.items.push(row);
        bucket.itemMap.set(variantKeyOf(row), row);
      });
      productStockMap.set(pid, bucket);
      return bucket;
    }

    const product = productMap?.get(pid) || null;
    const inventory = Array.isArray(product?.inventory) ? product.inventory : [];
    if (!inventory.length) return null;

    const syntheticRows = inventory
      .map((row) => ({
        _id: row?.stockItemId || row?._id || null,
        color: row?.color ?? null,
        size: row?.size ?? null,
        attributeValue: row?.attributeValue ?? row?.attribute ?? null,
        qtyOnHand:
          Number(row?.stockCatalog ?? row?.stock ?? 0) || 0,
      }))
      .filter((row) => row._id);

    if (!syntheticRows.length) return null;

    const bucket = { items: [], itemMap: new Map() };
    syntheticRows.forEach((row) => {
      bucket.items.push(row);
      bucket.itemMap.set(variantKeyOf(row), row);
    });
    productStockMap.set(pid, bucket);
    return bucket;
  }

  async function queueStockUsage(productId, variantKey, amount) {
    const qty = Math.max(0, Math.floor(Number(amount) || 0));
    if (qty <= 0) return;
    const pid = String(productId);
    const key = String(variantKey || "");
    const stockBucket = await ensureStockBucketForProduct(pid);
    if (!stockBucket) {
      fail(400, "Ürün için stok bulunamadı", { productId: pid });
    }
    const stockDoc = stockBucket.itemMap.get(key);
    if (!stockDoc) {
      fail(400, "Ürün için varyant bulunamadı", {
        productId: pid,
        variant: decodeVariantKey(key),
      });
    }
    const stockId = stockDoc._id?.toString?.();
    if (!stockId) {
      fail(500, "Stok kalemi kimliği eksik", { productId: pid });
    }
    const current = stockUsage.get(stockId) || {
      id: stockId,
      stockItemId: stockId,
      productId: pid,
      variantKey: key,
      qty: 0,
      source: "product",
      sku: stockDoc.sku || "",
      previousQtyOnHand:
        Number.isFinite(Number(stockDoc.qtyOnHand))
          ? Number(stockDoc.qtyOnHand)
          : null,
      remainingQtyOnHand:
        Number.isFinite(Number(stockDoc.qtyOnHand))
          ? Number(stockDoc.qtyOnHand)
          : null,
      productName: productMap?.get(pid)?.name || "",
      image: productMap?.get(pid)?.images?.[0]?.url || "",
    };
    current.qty += qty;
    stockUsage.set(stockId, current);
  }

  if (applyStockDeductions) {
    for (const [pid, variants] of catalogNeedMap.entries()) {
      if (!variants.size) continue;
      const pidStr = String(pid);
      for (const [vkey, entry] of variants.entries()) {
        const qty = Number(entry?.qty || 0);
        if (qty <= 0) continue;
        if (entry?.index === undefined || Number(entry.index) < 0) continue;
        await queueStockUsage(pidStr, vkey, qty);
      }
    }

    for (const [pid, variants] of setNeedMap.entries()) {
      if (!variants.size) continue;
      const pidStr = String(pid);
      for (const [vkey, needed] of variants.entries()) {
        const qty = Number(needed || 0);
        if (qty <= 0) continue;
        await queueStockUsage(pidStr, vkey, qty);
        const stockDoc = Array.from(stockUsage.values()).find(
          (usage) => usage.productId === pidStr && usage.variantKey === vkey
        );
        if (stockDoc) stockDoc.source = "set_selection";
      }
    }

    for (const usage of stockUsage.values()) {
      const previousRow =
        productStockMap?.get(usage.productId)?.itemMap?.get(usage.variantKey) || null;
      const query = StockItem.findOneAndUpdate(
        { _id: usage.id, qtyOnHand: { $gte: usage.qty } },
        { $inc: { qtyOnHand: -usage.qty } },
        { new: true }
      );
      if (session) query.session(session);
      const result = await query.lean();

      if (!result) {
        fail(409, "Yetersiz stok", {
          productId: usage.productId,
          variant: decodeVariantKey(usage.variantKey),
          requested: usage.qty,
        });
      }

      const bucket = productStockMap?.get(usage.productId);
      if (bucket) {
        bucket.itemMap.set(usage.variantKey, result);
      }
      usage.stockItemId = result._id;
      usage.sku = result.sku || usage.sku || "";
      usage.previousQtyOnHand = Number.isFinite(Number(previousRow?.qtyOnHand))
        ? Number(previousRow.qtyOnHand)
        : usage.previousQtyOnHand ?? null;
      usage.remainingQtyOnHand = Number.isFinite(Number(result?.qtyOnHand))
        ? Number(result.qtyOnHand)
        : usage.remainingQtyOnHand ?? null;

      const product = productMap?.get(usage.productId) || null;
      await maybeCreateLowStockNotification({
        ownerModel: "Product",
        owner: usage.productId,
        stockItemId: result._id,
        comboKey: result.comboKey,
        color: result.color,
        size: result.size,
        attributeValue: result.attributeValue,
        previousQty: previousRow?.qtyOnHand,
        qtyOnHand: result.qtyOnHand,
        productName: product?.name || "",
        productSlug: product?.slug || "",
        image: product?.images?.[0]?.url || "",
        session,
      });
    }
  }

  const accountingStockUsage = applyStockDeductions
    ? buildStockUsageSnapshot(stockUsage)
    : providedStockUsageEntries;

  let payment;
  let status = options.statusOverride || "pending";
  const invoice = normalizeInvoiceSnapshot(options.invoiceSnapshot);

  if (options.paymentOverride) {
    payment = {
      method: options.paymentOverride.method || "online",
      provider: options.paymentOverride.provider || null,
      txnId: options.paymentOverride.txnId || "",
      processorOrderId: options.paymentOverride.processorOrderId || "",
      paidAt: options.paymentOverride.paidAt || null,
      status: options.paymentOverride.status || "pending",
      currency:
        options.paymentOverride.currency ||
        options.currency ||
        PAYMENT_CURRENCY,
      amount: Number(options.paymentOverride.amount || total || 0),
      payer: options.paymentOverride.payer || null,
    };
  } else {
    const method = options.paymentMethod || "online";
    const provider = options.paymentProvider || null;
    const paymentStatus = options.paymentStatus || "pending";
    payment = {
      method,
      provider,
      status: paymentStatus,
      paidAt:
        paymentStatus === "success" ? options.paidAt || new Date() : null,
      currency: options.currency || PAYMENT_CURRENCY,
      amount: total,
    };
    status =
      paymentStatus === "success"
        ? options.statusOverride || "paid"
        : options.statusOverride || "pending";
  }

  const orderPayload = {
    orderNumber,
    user: userId || null,
    customer: {
      fullName:
        String(options.customerSnapshot?.fullName || "").trim() ||
        String(addressSnap?.fullName || "").trim(),
      email: String(options.customerSnapshot?.email || "").trim(),
      phone:
        String(options.customerSnapshot?.phone || "").trim() ||
        String(addressSnap?.phone || "").trim(),
      isGuest: options.customerSnapshot?.isGuest === true || !userId,
    },
    invoice,
    items: orderItems,
    address: addressSnap,
    note: orderNote,
    subtotal,
    shipping,
    shippingName,
    total,
    status,
    payment,
    coupon: couponSummary,
    pricing: pricingSummary,
    flags: options.flags || null,
    legalConsent: options.legalConsent || null,
    accounting: {
      stockApplied: accountingStockUsage.length > 0,
      couponConsumed: Boolean(
        (status === "paid" || payment?.status === "success") &&
          couponContext?.couponId
      ),
      stockUsage: accountingStockUsage,
      accountedAt:
        accountingStockUsage.length > 0 ||
        Boolean(
          (status === "paid" || payment?.status === "success") &&
            couponContext?.couponId
        )
          ? new Date()
          : null,
      revertedAt: null,
    },
  };

  const shouldConsumeCoupon =
    status === "paid" || payment?.status === "success";

  let order = null;
  try {
    order = session
      ? (await Order.create([orderPayload], { session }))[0]
      : await Order.create(orderPayload);

    if (shouldConsumeCoupon && couponContext?.couponId) {
      await consumeCouponAfterSuccess({
        userId,
        couponContext,
        orderId: order._id,
        session,
      });
    }

    await syncOrderPrintJobsSafely(order, { session });

    return order;
  } catch (error) {
    if (!session) {
      try {
        if (order?._id) {
          await rollbackCreatedOrderArtifacts(order._id);
        }
        if (shouldConsumeCoupon && couponContext?.couponId) {
          await restoreCouponAfterReversal({
            userId,
            couponContext,
          });
        }
        if (accountingStockUsage.length) {
          await restoreStockUsageSnapshot(accountingStockUsage);
        }
      } catch (rollbackError) {
        console.error("Failed to rollback order side effects", {
          orderId: order?._id?.toString?.() || "",
          error: rollbackError?.message || rollbackError,
        });
      }
    }
    throw error;
  }
}
