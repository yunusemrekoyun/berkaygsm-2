/**
 * Turns a paid Paynet session into an order. One path for every case: a
 * normal payment, a late payment on an expired/failed session and an admin
 * conversion from the review screen.
 *
 * The order is built from what the customer saw and paid at initialize (the
 * session's order snapshot and pricing), not from the live catalog, so price
 * changes, removed products or a coupon that ended do not block it. Stock:
 * an active reservation is committed; a released one is deducted again as far
 * as possible and any shortfall is flagged on the order for the owner.
 */
import mongoose from "mongoose";
import Order from "../models/Order.js";
import PaynetSession from "../models/PaynetSession.js";
import {
  buildOrderPreparation,
  deductStockEntriesBestEffort,
  finalizeOrder,
  releaseReservedStock,
  roundCurrency,
} from "../controllers/orderController.js";
import { runInMongoTransaction } from "../db/transaction.js";
import {
  PAYNET_CLAIMABLE_STATUSES,
  PAYNET_FINALIZE_LEASE_MS,
  noActiveFinalizeLease,
} from "./paynetSessionLifecycle.js";
import { sendOrderAdminEmail, sendOrderCustomerEmail } from "./emailService.js";
import { sendOrderReceivedSms } from "./smsService.js";
import { sendOrderAttentionAdminEmail } from "./mail/paymentReview.js";
import { createAdminNotification } from "./adminNotificationService.js";
import { logger } from "../utils/logger.js";

export const FINALIZE_LEASE_MS = PAYNET_FINALIZE_LEASE_MS;
export const DUPLICATE_WINDOW_MS = 24 * 60 * 60 * 1000;

class SessionAlreadyFinalizedError extends Error {
  constructor() {
    super("Paynet session already has an order");
    this.code = "SESSION_ALREADY_FINALIZED";
  }
}

// The session left the statuses this finalize run was allowed to close (for
// example an admin resolved it, or it was parked) while the order was being
// written. The order write is rolled back.
class SessionStateChangedError extends Error {
  constructor() {
    super("Paynet session changed while the order was being written");
    this.code = "SESSION_STATE_CHANGED";
  }
}

function withSession(query, mongoSession) {
  return mongoSession ? query.session(mongoSession) : query;
}

function toPlain(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function normalizePricing(pricing) {
  return {
    currency: String(pricing?.currency || "TRY").trim().toUpperCase(),
    subtotal: roundCurrency(Number(pricing?.subtotal || 0)),
    shipping: roundCurrency(Number(pricing?.shipping || 0)),
    discountAmount: roundCurrency(Number(pricing?.discountAmount || 0)),
    total: roundCurrency(Number(pricing?.total || 0)),
  };
}

/** Fields of the live re-pricing that differ from what was charged. */
export function diffPricing(live, charged) {
  const l = normalizePricing(live);
  const c = normalizePricing(charged);
  const changed = ["subtotal", "shipping", "discountAmount", "total"].filter(
    (key) => l[key] !== c[key]
  );
  if (!changed.length) return null;
  return Object.fromEntries(changed.map((key) => [key, { charged: c[key], live: l[key] }]));
}

/** Plain, JSON-safe copy of what the order needs, stored on the session. */
export function buildOrderSnapshot(details = {}) {
  return toPlain({
    version: 1,
    items: Array.isArray(details.orderItems) ? details.orderItems : [],
    shippingName: details.shippingName || "Standart Kargo",
    couponSummary: details.couponSummary || null,
    couponContext: details.couponContext || null,
    pricingSummary: details.pricingSummary || null,
  });
}

function hasActiveReservation(session) {
  const reservation = session?.stockReservation || {};
  return reservation.state === "reserved" && Array.isArray(reservation.entries) && reservation.entries.length > 0;
}

function reservationEntries(session) {
  const entries = session?.stockReservation?.entries;
  return Array.isArray(entries) ? entries : [];
}

// Last resort for sessions created before snapshots existed whose products
// can no longer be priced: keep quantities and names, totals come from pricing.
function buildFallbackItems(session) {
  const names = new Map(
    reservationEntries(session).map((entry) => [String(entry.productId), entry.productName])
  );
  return (session.items || []).map((item) => ({
    kind: item.kind === "set" ? "set" : "product",
    ref: item.id,
    name: names.get(String(item.id)) || (item.kind === "set" ? "Set" : "Ürün"),
    unitPrice: 0,
    originalUnitPrice: 0,
    qty: Math.max(1, Number(item.qty || 1) || 1),
    image: "",
    variant: item.variant || null,
    selections: Array.isArray(item.selections) ? item.selections : [],
    pricing: null,
  }));
}

/**
 * Order details from the session. The live catalog is only consulted to log
 * price drift and for old sessions without a snapshot.
 */
export async function resolveOrderDetails(session) {
  const charged = normalizePricing(session.pricing);
  let live = null;
  try {
    live = await buildOrderPreparation({
      userId: session.user ? String(session.user) : null,
      addressSnapshot: session.addressSnapshot,
      items: session.items,
      couponCode: session.couponCode || null,
      reservedStockEntries: hasActiveReservation(session) ? reservationEntries(session) : [],
      validateStock: false,
    });
  } catch (error) {
    logger.warn(
      { referanceNo: session.referanceNo, err: error?.message || String(error) },
      "paynet: catalog changed since payment started; using session snapshot"
    );
  }

  const drift = live ? diffPricing(live.summary, charged) : null;
  if (drift) {
    logger.warn(
      { referanceNo: session.referanceNo, drift },
      "paynet: price drift since payment started; order uses charged totals"
    );
  }

  const snapshot = session.orderSnapshot;
  let base;
  let source;
  if (Array.isArray(snapshot?.items) && snapshot.items.length) {
    source = "snapshot";
    base = {
      orderItems: toPlain(snapshot.items),
      shippingName: snapshot.shippingName || "Standart Kargo",
      couponSummary: snapshot.couponSummary || null,
      couponContext: snapshot.couponContext || null,
      pricingSummary: snapshot.pricingSummary || null,
    };
  } else if (live) {
    source = "live";
    base = {
      orderItems: live.details.orderItems,
      shippingName: live.details.shippingName,
      couponSummary: live.details.couponSummary,
      couponContext: live.details.couponContext,
      pricingSummary: live.details.pricingSummary,
    };
  } else {
    source = "fallback";
    base = {
      orderItems: buildFallbackItems(session),
      shippingName: "Standart Kargo",
      couponSummary: null,
      couponContext: null,
      pricingSummary: null,
    };
    logger.warn({ referanceNo: session.referanceNo }, "paynet: order lines rebuilt without prices");
  }

  return {
    source,
    drift,
    details: {
      ...base,
      userId: session.user || null,
      addressSnap: toPlain(session.addressSnapshot) || {},
      // What was charged, never a re-computation.
      subtotal: charged.subtotal,
      shipping: charged.shipping,
      total: charged.total,
      catalogNeedMap: new Map(),
      setNeedMap: new Map(),
      productMap: new Map(),
      productStockMap: new Map(),
    },
  };
}

function lineSignature(items = []) {
  return (Array.isArray(items) ? items : [])
    .map((item) => {
      const variant = item?.variant || {};
      const selections = (item?.selections || [])
        .map((s) => `${s.productId}/${s.color ?? ""}/${s.size ?? ""}/${s.attribute ?? ""}/${s.qtyInSet ?? 1}`)
        .sort()
        .join(",");
      return [
        item?.kind || "product",
        String(item?.ref || ""),
        Number(item?.qty || 1),
        variant.color ?? "",
        variant.size ?? "",
        variant.attribute ?? "",
        selections,
      ].join("|");
    })
    .sort()
    .join("#");
}

/** Paid orders of the same customer with the same lines in the last 24h. */
export async function findPossibleDuplicateOrders({ session, orderItems, now, mongoSession = null }) {
  const or = [];
  if (session.user) or.push({ user: session.user });
  const email = String(session.customer?.email || "").trim().toLowerCase();
  if (email) or.push({ "customer.email": email });
  if (!or.length) return [];

  const candidates = await withSession(
    Order.find({
      $or: or,
      createdAt: { $gte: new Date(now.getTime() - DUPLICATE_WINDOW_MS) },
      "payment.status": "success",
      status: { $ne: "cancelled" },
    }).select("orderNumber items"),
    mongoSession
  ).lean();

  const signature = lineSignature(orderItems);
  return (candidates || []).filter((order) => lineSignature(order.items) === signature);
}

async function claimFinalizeLease(sessionId, { now, statuses }) {
  return PaynetSession.findOneAndUpdate(
    {
      _id: sessionId,
      order: null,
      status: { $in: statuses },
      ...noActiveFinalizeLease(now),
    },
    { $set: { finalizingAt: now } },
    { new: true }
  ).lean();
}

async function releaseFinalizeLease(sessionId, leaseAt) {
  try {
    // Only our own lease; a newer holder keeps theirs.
    await PaynetSession.updateOne(
      { _id: sessionId, order: null, finalizingAt: leaseAt },
      { $set: { finalizingAt: null } }
    );
  } catch (error) {
    logger.error({ err: error?.message, sessionId: String(sessionId) }, "paynet: lease release failed");
  }
}

async function writeOrder({ sessionId, details, verified, now, mongoSession, withCoupon, review, statuses }) {
  const current = await withSession(PaynetSession.findById(sessionId), mongoSession).lean();
  if (!current) throw Object.assign(new Error("Ödeme oturumu bulunamadı"), { status: 404 });
  if (current.order) return { alreadyDone: true, orderId: String(current.order) };

  let stockUsageEntries = [];
  let shortfall = [];
  let deductedHere = [];
  if (hasActiveReservation(current)) {
    stockUsageEntries = reservationEntries(current);
  } else if (reservationEntries(current).length) {
    const deduction = await deductStockEntriesBestEffort(reservationEntries(current), {
      session: mongoSession,
    });
    stockUsageEntries = deduction.stockEntries;
    deductedHere = deduction.stockEntries;
    shortfall = deduction.shortfall;
  }

  let createdOrderId = null;
  try {
    return await createOrderAndCloseSession({
      current,
      sessionId,
      details,
      verified,
      now,
      mongoSession,
      withCoupon,
      review,
      statuses,
      stockUsageEntries,
      shortfall,
      onOrderCreated: (orderId) => {
        createdOrderId = orderId;
      },
    });
  } catch (error) {
    // With a transaction everything rolls back. Without one (standalone
    // MongoDB) undo what this attempt did by hand.
    if (!mongoSession) {
      try {
        if (createdOrderId && !(error instanceof SessionAlreadyFinalizedError)) {
          await Order.deleteOne({ _id: createdOrderId });
        }
        if (deductedHere.length) await releaseReservedStock(deductedHere);
      } catch (cleanupError) {
        logger.error({ err: cleanupError?.message }, "paynet: cleanup after failed order write failed");
      }
    }
    throw error;
  }
}

async function createOrderAndCloseSession({
  current,
  sessionId,
  details,
  verified,
  now,
  mongoSession,
  withCoupon,
  review,
  statuses,
  stockUsageEntries,
  shortfall,
  onOrderCreated,
}) {
  const duplicates = await findPossibleDuplicateOrders({
    session: current,
    orderItems: details.orderItems,
    now,
    mongoSession,
  });

  const couponDropped =
    !withCoupon && details.couponContext?.couponId ? details.couponContext.code || "?" : null;

  const flags =
    shortfall.length || duplicates.length || couponDropped
      ? {
          stockShortfall: shortfall,
          possibleDuplicatePayment: duplicates.length > 0,
          duplicateOrderNumbers: duplicates.map((order) => order.orderNumber).filter(Boolean),
          couponNotConsumed: couponDropped,
          resolvedAt: null,
          resolvedNote: "",
        }
      : null;

  const order = await finalizeOrder(
    { ...details, couponContext: withCoupon ? details.couponContext : null },
    {
      session: mongoSession,
      note: current.note || "",
      customerSnapshot: current.customer || null,
      invoiceSnapshot: { identityNumber: current.identityNumber },
      applyStockDeductions: false,
      stockUsageEntries,
      statusOverride: "paid",
      flags,
      legalConsent: current.legalConsent?.version ? current.legalConsent : null,
      paymentOverride: {
        method: "online",
        provider: "paynet",
        txnId: verified.txnId,
        processorOrderId: current.providerOrderId || current.referanceNo,
        paidAt: now,
        status: "success",
        currency: "TRY",
        amount: verified.amount,
        payer: {
          email: current.customer?.email || null,
          name: current.customer?.fullName || current.addressSnapshot?.fullName || null,
          providerPayerId: null,
          countryCode: "Turkey",
        },
      },
    }
  );
  onOrderCreated(order._id);

  const update = {
    status: "success",
    order: order._id,
    finalizedAt: now,
    finalizingAt: null,
    fingerprintKey: null,
    lastError: null,
    "stockReservation.state": stockUsageEntries.length ? "committed" : "none",
    "stockReservation.entries": stockUsageEntries,
    "stockReservation.committedAt": stockUsageEntries.length ? now : null,
  };
  if (review) update.review = review;

  // Only close the session if it is still in a status this run claimed and
  // still holds our lease; otherwise roll the order back.
  const updated = await PaynetSession.findOneAndUpdate(
    { _id: sessionId, order: null, status: { $in: statuses }, finalizingAt: now },
    { $set: update },
    mongoSession ? { new: true, session: mongoSession } : { new: true }
  ).lean();
  if (!updated) {
    const latest = await withSession(PaynetSession.findById(sessionId).select("order"), mongoSession).lean();
    throw latest?.order ? new SessionAlreadyFinalizedError() : new SessionStateChangedError();
  }

  return { alreadyDone: false, orderId: String(order._id), flags };
}

/**
 * Sends the order e-mails and SMS. Runs after the commit and never throws, so
 * a mail problem can never touch the payment state.
 */
export async function sendOrderCreatedNotifications(orderId, { flags = null } = {}) {
  try {
    const order = await Order.findById(orderId).lean();
    if (!order) return;
    const jobs = [
      sendOrderAdminEmail({ order }),
      sendOrderCustomerEmail({ order }),
      sendOrderReceivedSms(order),
      createAdminNotification("new_order", { order }),
    ];
    if (flags) jobs.push(sendOrderAttentionAdminEmail({ order }));
    const results = await Promise.allSettled(jobs);
    results
      .filter((result) => result.status === "rejected")
      .forEach((result) =>
        logger.error(
          { orderId: String(orderId), err: result.reason?.message || String(result.reason) },
          "paynet: order notification failed"
        )
      );
  } catch (error) {
    logger.error({ orderId: String(orderId), err: error?.message || String(error) }, "paynet: order notifications failed");
  }
}

/**
 * @param {object} params
 * @param {string|object} params.sessionId
 * @param {{ txnId: string, amount: number }} params.verified
 * @param {string[]} [params.statuses] - statuses that may be finalized
 * @param {object} [params.review] - stored on the session (admin conversion)
 * @returns {Promise<{ status: "created"|"already_done"|"busy"|"manual_review"|"error", orderId?: string, flags?: object|null, error?: Error }>}
 */
export async function finalizePaidPaynetSession({
  sessionId,
  verified,
  statuses = PAYNET_CLAIMABLE_STATUSES,
  review = null,
  now = new Date(),
}) {
  const id = mongoose.Types.ObjectId.isValid(String(sessionId)) ? sessionId : null;
  if (!id) return { status: "error", error: new Error("Geçersiz oturum") };

  const claimed = await claimFinalizeLease(id, { now, statuses: [...statuses] });
  if (!claimed) {
    const current = await PaynetSession.findById(id).select("status order").lean();
    if (current?.order) return { status: "already_done", orderId: String(current.order) };
    if (current?.status === "manual_review") return { status: "manual_review" };
    return { status: "busy" };
  }

  let outcome = null;
  let lastError = null;
  try {
    const { details } = await resolveOrderDetails(claimed);
    const modes = details.couponContext?.couponId ? [true, false] : [false];
    for (const withCoupon of modes) {
      try {
        outcome = await runInMongoTransaction((mongoSession) =>
          writeOrder({ sessionId: id, details, verified, now, mongoSession, withCoupon, review, statuses: [...statuses] })
        );
        if (!withCoupon && modes.length > 1) {
          logger.warn({ referanceNo: claimed.referanceNo }, "paynet: order created without consuming the coupon");
        }
        break;
      } catch (error) {
        lastError = error;
        if (error instanceof SessionAlreadyFinalizedError || error instanceof SessionStateChangedError) break;
        logger.error(
          { referanceNo: claimed.referanceNo, withCoupon, err: error?.message || String(error) },
          "paynet: order write failed"
        );
      }
    }
  } catch (error) {
    lastError = error;
  }

  if (!outcome) {
    const current = await PaynetSession.findById(id).select("order status").lean();
    if (current?.order) return { status: "already_done", orderId: String(current.order) };
    await releaseFinalizeLease(id, now);
    if (lastError instanceof SessionStateChangedError) {
      logger.warn(
        { referanceNo: claimed.referanceNo, status: current?.status || null },
        "paynet: session changed during finalize; order rolled back"
      );
      if (current?.status === "manual_review") return { status: "manual_review" };
      return { status: "state_changed", sessionStatus: current?.status || null };
    }
    return { status: "error", error: lastError };
  }

  if (outcome.alreadyDone) {
    await releaseFinalizeLease(id, now);
    return { status: "already_done", orderId: outcome.orderId };
  }

  // Post-commit work, outside every try that could touch the payment state.
  await sendOrderCreatedNotifications(outcome.orderId, { flags: outcome.flags });
  return { status: "created", orderId: outcome.orderId, flags: outcome.flags };
}
