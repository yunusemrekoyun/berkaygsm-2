// MNG shipment lifecycle of an order: creating the shipment when the admin
// marks the order shipped (with a visible, retryable failure state), and the
// periodic status sync that records tracking numbers and deliveries.
import Order from "../models/Order.js";
import Product from "../models/Product.js";
import SetModel from "../models/Set.js";
import { logger } from "../utils/logger.js";
import { notifyAlert } from "./alertService.js";
import { createShipmentFailedNotification } from "./adminNotificationService.js";
import { getPublicSiteUrl } from "./emailService.js";
import {
  sendOrderDeliveredEmail,
  sendTrackingNumberEmail,
} from "./mail/orderStatus.js";
import {
  MNG_DELIVERED_STATUS,
  MNG_STATUS,
  MngConfigError,
  buildTrackingUrl,
  createShipment,
  fetchShipmentStatus,
  normalizeShipmentRecord,
} from "./mngKargoService.js";
import { sendOrderShippedSms } from "./smsService.js";

// A create call that has not finished after this long is treated as dead.
export const SHIPMENT_PENDING_STALE_MS = 2 * 60 * 1000;
const PROBLEM_STATUS_CODES = new Set([6, 7, 8]);
const MAX_CONSECUTIVE_SYNC_ERRORS = 3;

function nowDate(now) {
  return now instanceof Date ? now : new Date(now ?? Date.now());
}

function orderIdOf(order) {
  return order?._id?.toString?.() || String(order?._id || "");
}

/**
 * Records a failed shipment creation and tells the owner (alert + admin panel
 * notification). Never throws.
 */
async function reportShipmentFailure(order, message, deps) {
  const orderId = orderIdOf(order);
  logger.error(
    { orderId, orderNumber: order?.orderNumber, err: message },
    "mng: shipment creation failed"
  );
  await Promise.allSettled([
    deps.notifyAlert({
      level: "error",
      title: "MNG kargo kaydı oluşturulamadı",
      details: { siparis: order?.orderNumber || orderId, hata: message },
      dedupeKey: `mng-create:${orderId}`,
    }),
    deps.createShipmentFailedNotification({
      orderId,
      orderNumber: order?.orderNumber,
      error: message,
    }),
  ]);
}

// Built per call: module bindings are only read when used.
const defaultShipmentDeps = () => ({
  Order,
  createShipment,
  notifyAlert,
  createShipmentFailedNotification,
});

/**
 * Makes sure the order has an MNG shipment. Safe to call twice: an existing
 * shipment is reused and a concurrent call does not create a second one.
 *
 * @returns {Promise<{ok: boolean, created?: boolean, status?: number, error?: string}>}
 */
export async function ensureShipmentCreated(order, { now, deps = {} } = {}) {
  const d = { ...defaultShipmentDeps(), ...deps };
  const at = nowDate(now);
  const orderId = orderIdOf(order);

  if (order?.shipment?.status === "created") return { ok: true, created: false };

  const staleBefore = new Date(at.getTime() - SHIPMENT_PENDING_STALE_MS);
  const claimed = await d.Order.findOneAndUpdate(
    {
      _id: order._id,
      $or: [
        { "shipment.status": { $nin: ["pending", "created"] } },
        { "shipment.status": "pending", "shipment.updatedAt": { $lt: staleBefore } },
      ],
    },
    {
      $set: {
        "shipment.status": "pending",
        "shipment.provider": "mng",
        "shipment.manual": false,
        "shipment.updatedAt": at,
      },
      $inc: { "shipment.attempts": 1 },
    },
    { new: true }
  );

  if (!claimed) {
    const current = await d.Order.findById(order._id).select("shipment").lean();
    if (current?.shipment?.status === "created") return { ok: true, created: false };
    return {
      ok: false,
      status: 409,
      error: "Kargo kaydı şu anda oluşturuluyor. Lütfen biraz sonra tekrar deneyin.",
    };
  }

  try {
    const shipment = await d.createShipment(claimed);
    await d.Order.updateOne(
      { _id: order._id },
      {
        $set: {
          "shipment.status": "created",
          "shipment.referenceId": shipment.referenceId || null,
          "shipment.shipmentId": shipment.shipmentId || null,
          "shipment.lastError": "",
          "shipment.createdAt": at,
          "shipment.updatedAt": at,
          "tracking.provider": "mng",
          "tracking.referenceId": shipment.referenceId || null,
          "tracking.shipmentId": shipment.shipmentId || null,
          "tracking.barcode": shipment.barcode || null,
          "tracking.trackingUrl": shipment.trackingUrl || null,
          "tracking.statusCode": 1,
          "tracking.statusLabel": MNG_STATUS[1],
          "tracking.deliveredAt": null,
          // null puts the new shipment first in the next sync batch
          "tracking.lastSyncedAt": null,
        },
      }
    );
    return { ok: true, created: true };
  } catch (error) {
    const message =
      error instanceof MngConfigError
        ? error.message
        : String(error?.message || error || "Bilinmeyen hata").slice(0, 500);
    await d.Order.updateOne(
      { _id: order._id },
      {
        $set: {
          "shipment.status": "failed",
          "shipment.lastError": message,
          "shipment.updatedAt": at,
        },
      }
    );
    await reportShipmentFailure(claimed, message, d);
    return { ok: false, status: 502, error: message };
  }
}

/**
 * The admin shipped the parcel without an MNG API record (e.g. created it in
 * the MNG panel after the API failed).
 */
export async function markShipmentManual(order, { now, deps = {} } = {}) {
  const d = { ...defaultShipmentDeps(), ...deps };
  const at = nowDate(now);
  await d.Order.updateOne(
    { _id: order._id, "shipment.status": { $ne: "created" } },
    {
      $set: {
        "shipment.status": "created",
        "shipment.provider": "manual",
        "shipment.manual": true,
        "shipment.updatedAt": at,
        "shipment.createdAt": at,
      },
    }
  );
}

/**
 * Applies one normalized MNG record to the order's tracking fields (mutates
 * `order`). Returns what changed so the caller can notify.
 */
export function applyShipmentRecord(order, normalized, { now, env = process.env } = {}) {
  const at = nowDate(now);
  if (!order.tracking) order.tracking = {};
  const tracking = order.tracking;
  const previousStatusCode = tracking.statusCode ?? null;
  const hadBarcode = Boolean(tracking.barcode);

  let statusCode =
    normalized.statusCode !== null && normalized.statusCode !== undefined
      ? Number(normalized.statusCode)
      : null;
  if (!Number.isFinite(statusCode)) statusCode = null;
  if (statusCode === null && normalized.isDelivered) statusCode = MNG_DELIVERED_STATUS;
  const delivered = statusCode === MNG_DELIVERED_STATUS || normalized.isDelivered === true;

  tracking.provider = tracking.provider || "mng";
  tracking.referenceId = normalized.referenceId || tracking.referenceId || null;
  tracking.shipmentId = normalized.shipmentId || tracking.shipmentId || null;
  if (statusCode !== null) {
    tracking.statusCode = statusCode;
    tracking.statusLabel = MNG_STATUS[statusCode] || tracking.statusLabel || null;
  }
  tracking.estimatedDeliveryDate =
    normalized.estimatedDeliveryDate || tracking.estimatedDeliveryDate || null;
  if (normalized.barcode) tracking.barcode = normalized.barcode;
  const trackingUrl = buildTrackingUrl(
    { barcode: tracking.barcode, trackingUrl: normalized.trackingUrl },
    env
  );
  if (trackingUrl) tracking.trackingUrl = trackingUrl;
  tracking.lastSyncedAt = at;

  if (delivered && !tracking.deliveredAt) tracking.deliveredAt = at;

  const completedNow = delivered && String(order.status || "").toLowerCase() === "shipped";
  if (completedNow) order.status = "completed";

  return {
    barcodeArrived: !hadBarcode && Boolean(tracking.barcode),
    delivered,
    completedNow,
    statusChanged: statusCode !== null && statusCode !== previousStatusCode,
    statusCode,
  };
}

// Customer mails after shipping only go to orders shipped with this flow (they
// have a shipment record), never to old orders the sync happens to pick up.
function canNotifyAfterShipping(order) {
  return order?.shipment?.status === "created";
}

/**
 * Sends a customer e-mail at most once: the flag is claimed atomically first
 * and released again if the send fails, so the next run retries.
 */
export async function sendOnce(order, flag, send, { now, OrderModel = Order } = {}) {
  const path = `customerNotifications.${flag}`;
  const claim = await OrderModel.updateOne(
    { _id: order._id, [path]: null },
    { $set: { [path]: nowDate(now) } }
  );
  if (!claim?.modifiedCount) return false;
  let result = null;
  try {
    result = await send();
  } catch (error) {
    result = { ok: false, error: error?.message };
  }
  if (!result?.ok && !result?.skipped) {
    await OrderModel.updateOne({ _id: order._id }, { $set: { [path]: null } });
    return false;
  }
  // "skipped" (no address / mail not configured) counts as done.
  return true;
}

async function buildReviewLinks(order, { ProductModel = Product, SetModelRef = SetModel } = {}) {
  const items = Array.isArray(order?.items) ? order.items : [];
  const productIds = items.filter((i) => i.kind === "product").map((i) => i.ref);
  const setIds = items.filter((i) => i.kind === "set").map((i) => i.ref);
  const [products, sets] = await Promise.all([
    productIds.length
      ? ProductModel.find({ _id: { $in: productIds } }).select("name slug").lean()
      : [],
    setIds.length ? SetModelRef.find({ _id: { $in: setIds } }).select("name slug").lean() : [],
  ]);
  const base = getPublicSiteUrl();
  return [
    ...products
      .filter((p) => p.slug)
      .map((p) => ({ name: p.name, url: `${base}/product/${encodeURIComponent(p.slug)}` })),
    ...sets
      .filter((s) => s.slug)
      .map((s) => ({ name: s.name, url: `${base}/set/${encodeURIComponent(s.slug)}` })),
  ];
}

function readPositiveInt(value, fallback) {
  const parsed = Math.floor(Number(value));
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

const defaultSyncDeps = () => ({
  Order,
  fetchShipmentStatus,
  notifyAlert,
  sendTrackingNumberEmail,
  sendOrderDeliveredEmail,
  sendOrderShippedSms,
  buildReviewLinks,
});

/**
 * One sync run: every shipped, not yet delivered order is checked, oldest
 * check first, up to `batchSize` orders and `timeBudgetMs`. Running it again
 * is harmless: mails and SMS are sent once, completed orders drop out.
 */
export async function syncShippedOrders({
  env = process.env,
  batchSize = readPositiveInt(env.MNG_SYNC_BATCH_SIZE, 25),
  timeBudgetMs = readPositiveInt(env.MNG_SYNC_TIME_BUDGET_MS, 60_000),
  clock = () => Date.now(),
  deps = {},
} = {}) {
  const d = { ...defaultSyncDeps(), ...deps };
  const startedAt = clock();
  const summary = {
    checked: 0,
    updated: 0,
    notFound: 0,
    trackingNumbers: 0,
    delivered: 0,
    completed: 0,
    errors: 0,
    remaining: 0,
    aborted: null,
  };

  const filter = { status: "shipped", "tracking.deliveredAt": null };
  const orders = await d.Order.find(filter)
    .sort({ "tracking.lastSyncedAt": 1, createdAt: 1 })
    .limit(batchSize)
    .populate("user", "firstName lastName email phone");

  let consecutiveErrors = 0;
  for (const order of orders) {
    if (clock() - startedAt > timeBudgetMs) {
      summary.aborted = "time_budget";
      break;
    }
    summary.checked += 1;
    const referenceId =
      order.tracking?.referenceId || order.shipment?.referenceId || order.orderNumber;

    try {
      const record = await d.fetchShipmentStatus(referenceId, { env });
      consecutiveErrors = 0;
      const now = new Date(clock());

      if (!record) {
        summary.notFound += 1;
        await d.Order.updateOne({ _id: order._id }, { $set: { "tracking.lastSyncedAt": now } });
        continue;
      }

      const change = applyShipmentRecord(order, normalizeShipmentRecord(record, referenceId), {
        now,
        env,
      });
      order.markModified?.("tracking");
      await order.save();
      summary.updated += 1;

      if (change.statusChanged && PROBLEM_STATUS_CODES.has(change.statusCode)) {
        void d.notifyAlert({
          level: "warning",
          title: `Kargo sorunu: ${MNG_STATUS[change.statusCode]}`,
          details: { siparis: order.orderNumber, durum: MNG_STATUS[change.statusCode] },
          dedupeKey: `mng-status:${orderIdOf(order)}:${change.statusCode}`,
        });
      }

      if (change.barcodeArrived && canNotifyAfterShipping(order)) {
        summary.trackingNumbers += 1;
        const user = order.user && typeof order.user === "object" ? order.user : null;
        const sent = await sendOnce(
          order,
          "trackingAt",
          () =>
            d.sendTrackingNumberEmail({
              order,
              user,
              barcode: order.tracking.barcode,
              trackingUrl: order.tracking.trackingUrl,
            }),
          { now, OrderModel: d.Order }
        );
        if (sent) {
          d.sendOrderShippedSms(order).catch((error) =>
            logger.warn({ orderId: orderIdOf(order), err: error?.message }, "mng-sync: sms failed")
          );
        }
      }

      if (change.delivered) summary.delivered += 1;
      if (change.completedNow) {
        summary.completed += 1;
        if (canNotifyAfterShipping(order)) {
          const user = order.user && typeof order.user === "object" ? order.user : null;
          await sendOnce(
            order,
            "deliveredAt",
            async () =>
              d.sendOrderDeliveredEmail({
                order,
                user,
                reviewLinks: await d.buildReviewLinks(order).catch(() => []),
              }),
            { now, OrderModel: d.Order }
          );
        }
      }
    } catch (error) {
      if (error instanceof MngConfigError) {
        summary.aborted = "config";
        summary.errors += 1;
        break;
      }
      summary.errors += 1;
      consecutiveErrors += 1;
      logger.warn(
        { orderNumber: order.orderNumber, err: error?.message },
        "mng-sync: order check failed"
      );
      await d.Order.updateOne(
        { _id: order._id },
        { $set: { "tracking.lastSyncedAt": new Date(clock()) } }
      ).catch(() => {});
      if (consecutiveErrors >= MAX_CONSECUTIVE_SYNC_ERRORS) {
        summary.aborted = "errors";
        break;
      }
    }
  }

  summary.remaining = Math.max(0, orders.length - summary.checked);
  summary.durationMs = clock() - startedAt;

  if (summary.aborted === "errors" || summary.aborted === "config") {
    void d.notifyAlert({
      level: "error",
      title: "MNG kargo senkronu çalışmadı",
      details: summary,
      dedupeKey: "mng-sync:failed",
    });
  }
  return summary;
}
