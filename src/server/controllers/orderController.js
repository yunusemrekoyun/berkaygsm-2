/**
 * Order HTTP handlers (customer, public tracking and admin status changes).
 * The order logic lives in src/server/services/order/; this module also
 * re-exports the pieces other modules (Paynet flow, tests) import from here.
 */
import { findLatestPrintJobForOrder } from "../services/printJobService.js";
import { logger } from "../utils/logger.js";
import {
  shapeCustomerOrder,
  shapeOrder,
  shapePublicOrder,
} from "../services/order/orderShaping.js";
import {
  findAdminOrder,
  findCustomerOrder,
  findPublicTrackOrder,
  listCustomerOrders,
} from "../services/order/orderQueries.js";
import { changeOrderStatus } from "../services/order/orderStatusService.js";

export { runInMongoTransaction } from "../db/transaction.js";
export {
  PAYMENT_CURRENCY,
  normalizeCode,
  roundCurrency,
} from "../services/order/orderCommon.js";
export {
  matchesPublicTrackingEmail,
  normalizePublicOrderNumber,
  shapeCustomerOrder,
  shapeOrder,
  shapePublicOrder,
} from "../services/order/orderShaping.js";
export { summarizeOrderItems } from "../services/order/orderCartInput.js";
export {
  buildPreparedStockUsageEntries,
  buildReservedStockEntryMap,
  deductStockEntriesBestEffort,
  releaseReservedStock,
  reservePreparedStock,
  validateCombinedTrackedStock,
} from "../services/order/orderStockAccounting.js";
export { buildOrderPreparation } from "../services/order/orderPreparation.js";
export { finalizeOrder } from "../services/order/orderFinalization.js";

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
    // 410, not 5xx: this is a retired route, not a server failure, so it must
    // not raise an operational alert.
    return res.status(410).json({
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

/** GET /api/orders/mine  */
export async function myOrders(req, res) {
  try {
    const list = await listCustomerOrders(req.userId);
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
    const o = await findCustomerOrder(req.userId, req.params.id);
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

/** Admin: GET /api/orders/:id */
export async function adminGetOrder(req, res) {
  try {
    const order = await findAdminOrder(req.params.id);
    if (!order) return res.status(404).json({ message: "Sipariş bulunamadı" });
    const printJob = await findLatestPrintJobForOrder(order._id);
    res.json({ order: shapeOrder(order, printJob) });
  } catch (error) {
    res.status(500).json({ message: error.message || "Sipariş alınamadı" });
  }
}

/** Admin: PATCH /api/orders/:id/status */
export async function updateOrderStatus(req, res) {
  try {
    const result = await changeOrderStatus(req.params.id, req.body || {});
    if (result.shipmentError) {
      return res
        .status(result.shipmentError.status)
        .json(result.shipmentError.body);
    }
    if (result.notFound) {
      return res.status(404).json({ message: "Sipariş bulunamadı" });
    }
    res.json({ order: result.order });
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
