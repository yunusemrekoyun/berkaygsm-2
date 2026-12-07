import crypto from "crypto";
import mongoose from "mongoose";
import Order from "../models/Order.js";
import StockItem from "../models/StockItem.js";
import PrintJob from "../models/PrintJob.js";
import { runInMongoTransaction } from "../db/transaction.js";
import {
  consumeCouponAfterSuccess,
  restoreCouponAfterReversal,
} from "../utils/couponEngine.js";
import {
  findLatestPrintJobForOrder,
  syncPrintJobsForOrder,
} from "../services/printJobService.js";
import { maybeCreateLowStockNotification } from "../services/adminNotificationService.js";
import {
  sendOrderShippedEmail,
} from "../services/emailService.js";
import { sendOrderCancelledEmail } from "../services/mail/orderStatus.js";
import {
  ensureShipmentCreated,
  markShipmentManual,
  sendOnce,
} from "../services/orderShipmentService.js";
import { getTransitionError } from "../../utils/orderStatusTransitions.js";
import { logger } from "../utils/logger.js";
import {
  buildOrderCouponContext,
  buildOrderStockUsageEntries,
  deriveOrderAccountingState,
  pickAccountingStockUsageSnapshot,
  shouldOrderHaveAccountingEffects,
} from "../utils/orderAccounting.js";
import {
  DEFAULT_INVOICE_IDENTITY_NUMBER,
  DEFAULT_INVOICE_TAX_OFFICE,
  DEFAULT_INVOICE_TYPE,
  PAYMENT_CURRENCY,
  decodeVariantKey,
  fail,
  isObjectIdLike,
  normalizeCode,
  roundCurrency,
  variantKeyOf,
} from "../services/order/orderCommon.js";
import {
  matchesPublicTrackingEmail,
  normalizeLookupEmail,
  normalizePublicOrderNumber,
  shapeCustomerOrder,
  shapeOrder,
  shapePublicOrder,
} from "../services/order/orderShaping.js";
import { summarizeOrderItems } from "../services/order/orderCartInput.js";
import {
  applyOrderStockAccounting,
  buildPreparedStockUsageEntries,
  buildReservedStockEntryMap,
  buildStockUsageSnapshot,
  deductStockEntriesBestEffort,
  hydrateMissingProductStockBuckets,
  releaseReservedStock,
  reservePreparedStock,
  restoreStockUsageSnapshot,
  validateCombinedTrackedStock,
} from "../services/order/orderStockAccounting.js";
import { buildOrderPreparation } from "../services/order/orderPreparation.js";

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

function toBoolean(value) {
  if (value === undefined) return undefined;
  if (typeof value === "boolean") return value;
  if (typeof value === "string") return value.toLowerCase() === "true";
  return Boolean(value);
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

function setOrderAccounting(order, values = {}) {
  if (!order || typeof order !== "object") return;
  order.accounting = {
    ...(order.accounting && typeof order.accounting === "object"
      ? order.accounting.toObject?.() || order.accounting
      : {}),
    ...values,
  };
}

async function rollbackCreatedOrderArtifacts(orderId) {
  if (!mongoose.Types.ObjectId.isValid(orderId)) return;
  await Promise.all([
    PrintJob.deleteMany({ order: orderId }),
    Order.deleteOne({ _id: orderId }),
  ]);
}

async function syncOrderPrintJobsSafely(order, options = {}) {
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

async function finalizeOrder(prepared, options = {}) {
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

/**
 * POST /api/orders
 * Body: {
 *   addressId: string,
 *   items: [{
 *     kind: "product"|"set",
 *     id: "<ObjectId>",
 *     qty: number,
 *     // kind === 'set' için zorunlu:
 *     selections?: [{ productId, color, size, attribute, qtyInSet }]
 *   }],
 *   couponCode?: string
 * }
 * Not: Fiyat güvenliği için backend fiyatı DB'den çeker.
 */
export async function createOrder(req, res) {
  try {
    return res.status(503).json({
      code: "DIRECT_ORDER_CREATION_DISABLED",
      message:
        "Doğrudan sipariş oluşturma kapalı. Checkout akışı Paynet ödeme oturumu üzerinden ilerlemeli.",
    });
  } catch (err) {
    if (err.status) {
      const payload = { message: err.message || "İstek başarısız" };
      if (err.extra || err.details) payload.details = err.extra || err.details;
      return res.status(err.status).json(payload);
    }
    res.status(500).json({ message: err.message || "Sipariş oluşturulamadı" });
  }
}

export {
  buildOrderPreparation,
  buildPreparedStockUsageEntries,
  buildReservedStockEntryMap,
  deductStockEntriesBestEffort,
  finalizeOrder,
  validateCombinedTrackedStock,
  reservePreparedStock,
  releaseReservedStock,
  shapeOrder,
  summarizeOrderItems,
  matchesPublicTrackingEmail,
  shapeCustomerOrder,
  shapePublicOrder,
  normalizePublicOrderNumber,
  normalizeCode,
  roundCurrency,
  PAYMENT_CURRENCY,
  runInMongoTransaction,
};

/** GET /api/orders/mine  */
export async function myOrders(req, res) {
  try {
    const list = await Order.find({ user: req.userId }).sort({ createdAt: -1 });
    res.json({
      orders: list.map((order) => shapeCustomerOrder(order)),
    });
  } catch (err) {
    res.status(500).json({ message: err.message || "Siparişler alınamadı" });
  }
}

/** GET /api/orders/:id */
export async function getOrder(req, res) {
  try {
    let o = null;
    if (isObjectIdLike(req.params.id)) {
      o = await Order.findOne({ _id: req.params.id, user: req.userId });
    }
    if (!o) {
      o = await Order.findOne({
        orderNumber: req.params.id,
        user: req.userId,
      });
    }
    if (!o) return res.status(404).json({ message: "Sipariş bulunamadı" });
    res.json({ order: shapeCustomerOrder(o) });
  } catch (err) {
    res.status(500).json({ message: err.message || "Siparişler alınamadı" });
  }
}

/** GET /api/orders/track/:idOrNumber
 *
 * Public sipariş takibi. Sipariş numarası veya ID ile çalışır.
 * Response `shapePublicOrder` ile maskelenmiş gelir.
 */
export async function trackOrder(req, res) {
  try {
    const order = await findPublicTrackOrder(
      req.params.idOrNumber,
      req.query?.email
    );
    if (!order) return res.status(404).json({ message: "Sipariş bulunamadı" });

    res.json({ order: shapePublicOrder(order) });
  } catch (err) {
    res.status(500).json({ message: err.message || "Siparişler alınamadı" });
  }
}

async function findOrderByIdOrNumber(idOrNumber, session = null) {
  if (isObjectIdLike(idOrNumber)) {
    const byIdQuery = Order.findById(idOrNumber);
    if (session) byIdQuery.session(session);
    const byId = await byIdQuery;
    if (byId) return byId;
  }
  const byNumberQuery = Order.findOne({ orderNumber: idOrNumber });
  if (session) byNumberQuery.session(session);
  return byNumberQuery;
}

async function findPublicTrackOrder(idOrNumber, email, session = null) {
  const lookupEmail = normalizeLookupEmail(email);
  if (!lookupEmail) return null;

  let order = null;
  if (isObjectIdLike(idOrNumber)) {
    const byIdQuery = Order.findById(idOrNumber).populate("user", "email");
    if (session) byIdQuery.session(session);
    order = await byIdQuery;
  }

  if (!order) {
    // Order numbers are stored upper case (AYY-YYYYMMDD-HEX); customers often
    // type them in lower case.
    const byNumberQuery = Order.findOne({
      orderNumber: normalizePublicOrderNumber(idOrNumber),
    }).populate("user", "email");
    if (session) byNumberQuery.session(session);
    order = await byNumberQuery;
  }

  if (!order) return null;
  if (!matchesPublicTrackingEmail(order, lookupEmail)) return null;
  return order;
}

/** Admin: GET /api/orders/:id */
export async function adminGetOrder(req, res) {
  try {
    let order = null;
    if (isObjectIdLike(req.params.id)) {
      order = await Order.findById(req.params.id).populate(
        "user",
        "firstName lastName email phone"
      );
    }
    if (!order) {
      order = await Order.findOne({
        orderNumber: req.params.id,
      }).populate("user", "firstName lastName email phone");
    }
    if (!order) return res.status(404).json({ message: "Sipariş bulunamadı" });
    const printJob = await findLatestPrintJobForOrder(order._id);
    res.json({ order: shapeOrder(order, printJob) });
  } catch (error) {
    res.status(500).json({ message: error.message || "Sipariş alınamadı" });
  }
}

/**
 * Throws unless `order` may move to `nextStatus`. `expectedStatus` is the
 * status the admin saw; a mismatch means someone else changed it meanwhile.
 */
function assertStatusChange(order, nextStatus, expectedStatus) {
  const current = String(order?.status || "").toLowerCase();
  if (expectedStatus !== undefined && expectedStatus !== null && expectedStatus !== "") {
    if (String(expectedStatus).toLowerCase() !== current) {
      fail(409, "Sipariş durumu bu arada değişmiş. Listeyi yenileyip tekrar deneyin.", {
        code: "STATUS_CHANGED",
      });
    }
  }
  const transitionError = getTransitionError(current, nextStatus);
  if (transitionError) {
    fail(409, transitionError, { code: "INVALID_TRANSITION" });
  }
}

async function loadAdminOrderPayload(orderId) {
  const order = await Order.findById(orderId).populate(
    "user",
    "firstName lastName email phone"
  );
  if (!order) return null;
  const printJob = await findLatestPrintJobForOrder(order._id);
  return shapeOrder(order, printJob);
}

/**
 * Before an order becomes "shipped" it needs an MNG shipment (or the admin's
 * explicit "shipped without MNG" choice). Returns an error payload when the
 * shipment could not be created; the order status is then left unchanged.
 */
async function prepareShipmentForStatusChange(order, shipmentMode) {
  const result =
    shipmentMode === "manual"
      ? await markShipmentManual(order)
      : await ensureShipmentCreated(order);
  if (result.ok) return null;
  const pending = result.status === 409;
  return {
    status: pending ? 409 : 422,
    body: {
      message: pending
        ? result.error
        : `Kargo kaydı oluşturulamadı, sipariş durumu değiştirilmedi. ${result.error}`,
      code: pending ? "SHIPMENT_PENDING" : "SHIPMENT_FAILED",
      order: await loadAdminOrderPayload(order._id),
    },
  };
}

/** Customer e-mails after a committed status change; each is sent once. */
async function sendStatusChangeNotifications(order, { previousStatus }) {
  const status = String(order.status || "").toLowerCase();
  if (status === previousStatus) return;
  const user = order.user && typeof order.user === "object" ? order.user : null;

  if (status === "shipped") {
    if (!order.tracking?.shippedAt) {
      await Order.updateOne(
        { _id: order._id },
        { $set: { "tracking.shippedAt": new Date() } }
      );
    }
    await sendOnce(order, "shippedAt", () =>
      sendOrderShippedEmail({
        order,
        user,
        barcode: order.tracking?.barcode,
        trackingUrl: order.tracking?.trackingUrl,
        manual: order.shipment?.manual === true,
      })
    );
  }

  if (status === "cancelled") {
    await sendOnce(order, "cancelledAt", () => sendOrderCancelledEmail({ order, user }));
  }
}

/** Admin: PATCH /api/orders/:id/status */
export async function updateOrderStatus(req, res) {
  try {
    const {
      status,
      paymentMethod,
      paymentTxnId,
      markPaid,
      fromStatus,
      shipmentMode,
    } = req.body || {};
    const nextStatusRaw =
      status !== undefined ? String(status).toLowerCase() : undefined;

    if (nextStatusRaw !== undefined) {
      const current = await findOrderByIdOrNumber(req.params.id);
      if (!current) {
        fail(404, "Sipariş bulunamadı");
      }
      assertStatusChange(current, nextStatusRaw, fromStatus);
      if (nextStatusRaw === "shipped") {
        const shipmentError = await prepareShipmentForStatusChange(current, shipmentMode);
        if (shipmentError) {
          return res.status(shipmentError.status).json(shipmentError.body);
        }
      }
    }

    const updateResult = await runInMongoTransaction(async (session, tx) => {
      const order = await findOrderByIdOrNumber(req.params.id, session);
      if (!order) {
        fail(404, "Sipariş bulunamadı");
      }

      const rollbackSteps = [];
      const accountingState = deriveOrderAccountingState(order);
      const previousStatus = String(order.status || "").toLowerCase();

      if (nextStatusRaw !== undefined) {
        // Re-checked on the fresh copy: a parallel request may have won.
        assertStatusChange(order, nextStatusRaw, fromStatus);
        if (nextStatusRaw === "shipped" && order.shipment?.status !== "created") {
          fail(409, "Kargo kaydı bulunamadı. Lütfen tekrar deneyin.", {
            code: "SHIPMENT_MISSING",
          });
        }
        order.status = nextStatusRaw;
      }

      if (paymentMethod !== undefined) {
        order.payment.method = String(paymentMethod) || "online";
      }

      if (paymentTxnId !== undefined) {
        order.payment.txnId = String(paymentTxnId);
      }

      const markPaidBool = toBoolean(markPaid);

      if (markPaidBool === true || nextStatusRaw === "paid") {
        order.payment.paidAt = order.payment.paidAt || new Date();
        order.payment.status = "success";
      }
      if (markPaidBool === false) {
        order.payment.paidAt = null;
        order.payment.status = "pending";
      }

      const nextShouldApplyAccounting = shouldOrderHaveAccountingEffects(order);
      const stockEntries = buildOrderStockUsageEntries(order);
      const existingAccountingStockUsage = Array.isArray(order.accounting?.stockUsage)
        ? order.accounting.stockUsage
        : [];
      const couponContext = buildOrderCouponContext(order);
      const orderUserId = order.user?._id?.toString?.() || order.user?.toString?.() || order.user;

      let nextStockApplied = accountingState.stockApplied;
      let nextCouponConsumed = accountingState.couponConsumed;
      let nextAccountingStockUsage = pickAccountingStockUsageSnapshot({
        existingUsage: existingAccountingStockUsage,
        fallbackUsage: stockEntries,
      });

      const registerRollback = (callback) => {
        if (tx?.atomic === false && typeof callback === "function") {
          rollbackSteps.push(callback);
        }
      };

      try {
        if (nextShouldApplyAccounting && !accountingState.stockApplied) {
          const stockResult = await applyOrderStockAccounting(order, {
            session,
            stockEntries,
          });
          nextStockApplied = stockResult.applied;
          nextAccountingStockUsage = pickAccountingStockUsageSnapshot({
            existingUsage: existingAccountingStockUsage,
            appliedUsage: stockResult.stockEntries,
            fallbackUsage: stockEntries,
          });
          registerRollback(async () => {
            if (stockResult.stockEntries.length) {
              await restoreStockUsageSnapshot(stockResult.stockEntries);
            }
          });
        }

        if (!nextShouldApplyAccounting && accountingState.stockApplied) {
          await restoreStockUsageSnapshot(stockEntries, session);
          nextStockApplied = false;
          nextAccountingStockUsage = pickAccountingStockUsageSnapshot({
            existingUsage: existingAccountingStockUsage,
            fallbackUsage: stockEntries,
          });
          registerRollback(async () => {
            if (stockEntries.length) {
              await applyOrderStockAccounting(order, { stockEntries });
            }
          });
        }

        if (
          nextShouldApplyAccounting &&
          couponContext?.couponId &&
          !accountingState.couponConsumed
        ) {
          await consumeCouponAfterSuccess({
            userId: orderUserId,
            couponContext,
            orderId: order._id,
            session,
          });
          nextCouponConsumed = true;
          registerRollback(async () => {
            await restoreCouponAfterReversal({
              userId: orderUserId,
              couponContext,
            });
          });
        }

        if (
          !nextShouldApplyAccounting &&
          couponContext?.couponId &&
          accountingState.couponConsumed
        ) {
          await restoreCouponAfterReversal({
            userId: orderUserId,
            couponContext,
            session,
          });
          nextCouponConsumed = false;
          registerRollback(async () => {
            await consumeCouponAfterSuccess({
              userId: orderUserId,
              couponContext,
              orderId: order._id,
            });
          });
        }

        setOrderAccounting(order, {
          stockApplied: nextStockApplied,
          couponConsumed: nextCouponConsumed,
          stockUsage: nextAccountingStockUsage,
          accountedAt: nextShouldApplyAccounting
            ? accountingState.accountedAt || order.payment?.paidAt || new Date()
            : accountingState.accountedAt || null,
          revertedAt:
            !nextShouldApplyAccounting &&
            (accountingState.stockApplied || accountingState.couponConsumed)
              ? new Date()
              : order.accounting?.revertedAt || null,
        });

        if (session) {
          order.$session(session);
        }
        await order.save();
      } catch (error) {
        if (tx?.atomic === false) {
          for (let index = rollbackSteps.length - 1; index >= 0; index -= 1) {
            try {
              await rollbackSteps[index]();
            } catch (rollbackError) {
              logger.error(
                {
                  orderId: order._id?.toString?.() || "",
                  err: rollbackError?.message || String(rollbackError),
                },
                "order status: rollback of side effects failed"
              );
            }
          }
        }
        throw error;
      }

      await syncOrderPrintJobsSafely(order, { session });
      return {
        orderId: order._id?.toString?.() || "",
        previousStatus,
      };
    });

    const order = await Order.findById(updateResult?.orderId || "").populate(
      "user",
      "firstName lastName email phone"
    );
    if (!order) return res.status(404).json({ message: "Sipariş bulunamadı" });

    try {
      await sendStatusChangeNotifications(order, {
        previousStatus: updateResult.previousStatus,
      });
    } catch (notifyError) {
      logger.error(
        { orderId: order._id?.toString?.(), err: notifyError?.message },
        "order status: customer notification failed"
      );
    }

    res.json({ order: await loadAdminOrderPayload(order._id) });
  } catch (error) {
    if (error?.status) {
      const payload = { message: error.message || "Sipariş güncellenemedi" };
      if (error.code) payload.code = error.code;
      if (error.extra || error.details) {
        payload.details = error.extra || error.details;
      }
      return res.status(error.status).json(payload);
    }
    logger.error({ err: error?.message || String(error) }, "order status: update failed");
    res.status(500).json({ message: error.message || "Sipariş güncellenemedi" });
  }
}
