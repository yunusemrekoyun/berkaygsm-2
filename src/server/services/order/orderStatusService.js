/**
 * Admin order status changes: transition checks, the MNG shipment step,
 * stock and coupon accounting inside one transaction, and the customer
 * e-mails sent after the change is committed.
 */
import Order from "../../models/Order.js";
import { runInMongoTransaction } from "../../db/transaction.js";
import {
  consumeCouponAfterSuccess,
  restoreCouponAfterReversal,
} from "../../utils/couponEngine.js";
import { findLatestPrintJobForOrder } from "../printJobService.js";
import { sendOrderShippedEmail } from "../emailService.js";
import { sendOrderCancelledEmail } from "../mail/orderStatus.js";
import {
  ensureShipmentCreated,
  markShipmentManual,
  sendOnce,
} from "../orderShipmentService.js";
import { getTransitionError } from "../../../utils/orderStatusTransitions.js";
import { logger } from "../../utils/logger.js";
import {
  buildOrderCouponContext,
  buildOrderStockUsageEntries,
  deriveOrderAccountingState,
  pickAccountingStockUsageSnapshot,
  shouldOrderHaveAccountingEffects,
} from "../../utils/orderAccounting.js";
import { fail } from "./orderCommon.js";
import { shapeOrder } from "./orderShaping.js";
import {
  applyOrderStockAccounting,
  restoreStockUsageSnapshot,
} from "./orderStockAccounting.js";
import { syncOrderPrintJobsSafely } from "./orderFinalization.js";
import { findOrderByIdOrNumber } from "./orderQueries.js";

function toBoolean(value) {
  if (value === undefined) return undefined;
  if (typeof value === "boolean") return value;
  if (typeof value === "string") return value.toLowerCase() === "true";
  return Boolean(value);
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

/**
 * Applies an admin status/payment change to an order (by id or order
 * number). Returns `{ shipmentError }` when the MNG shipment step failed,
 * `{ notFound: true }` when the order vanished after the update, otherwise
 * `{ order }` with the admin payload. Request errors are thrown via fail().
 */
export async function changeOrderStatus(idOrNumber, body) {
  const {
    status,
    paymentMethod,
    paymentTxnId,
    markPaid,
    fromStatus,
    shipmentMode,
  } = body || {};
  const nextStatusRaw =
    status !== undefined ? String(status).toLowerCase() : undefined;

  if (nextStatusRaw !== undefined) {
    const current = await findOrderByIdOrNumber(idOrNumber);
    if (!current) {
      fail(404, "Sipariş bulunamadı");
    }
    assertStatusChange(current, nextStatusRaw, fromStatus);
    if (nextStatusRaw === "shipped") {
      const shipmentError = await prepareShipmentForStatusChange(current, shipmentMode);
      if (shipmentError) {
        return { shipmentError };
      }
    }
  }

  const updateResult = await runInMongoTransaction(async (session, tx) => {
    const order = await findOrderByIdOrNumber(idOrNumber, session);
    if (!order) {
      fail(404, "Sipariş bulunamadı");
    }

    const rollbackSteps = [];
    const accountingState = deriveOrderAccountingState(order);
    // An order that is already accountable keeps the decision recorded when
    // it became so (e.g. a late payment with a stock shortfall or an unused
    // coupon); only a fresh transition into "accountable" applies effects.
    const wasAccountable = shouldOrderHaveAccountingEffects(order);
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
      if (nextShouldApplyAccounting && !wasAccountable && !accountingState.stockApplied) {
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
        !wasAccountable &&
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
  if (!order) return { notFound: true };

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

  return { order: await loadAdminOrderPayload(order._id) };
}
