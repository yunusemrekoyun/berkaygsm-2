// Admin "Ödeme İnceleme": payments parked for manual review and paid orders
// flagged for the owner (stock shortfall, possible duplicate payment).
import mongoose from "mongoose";
import Order from "../models/Order.js";
import PaynetSession from "../models/PaynetSession.js";
import { resolvePaynetReviewSession } from "../services/paynetSessionLifecycle.js";
import {
  RECHECK_MIN_AGE_MS,
  convertReviewSessionToOrder,
} from "../services/paynetPaymentProcessor.js";
import { sendPaymentResolvedCustomerEmail } from "../services/mail/paymentReview.js";
import { logger } from "../utils/logger.js";

const NOTE_MAX = 1000;

function readNote(req) {
  return String(req.body?.note || "").trim().slice(0, NOTE_MAX);
}

function isValidId(id) {
  return mongoose.Types.ObjectId.isValid(String(id || ""));
}

function shapeReviewSession(s) {
  return {
    id: String(s._id),
    referanceNo: s.referanceNo,
    status: s.status,
    total: s.pricing?.total ?? null,
    paidAmount: s.verification?.paidAmount ?? null,
    currency: s.pricing?.currency || "TRY",
    customer: {
      fullName: s.customer?.fullName || s.addressSnapshot?.fullName || "",
      email: s.customer?.email || "",
      phone: s.customer?.phone || s.addressSnapshot?.phone || "",
    },
    reasonCode: s.lastError?.code || null,
    orphan: s.orphan === true,
    itemCount: Array.isArray(s.items) ? s.items.length : 0,
    canConvert: s.status === "manual_review" && s.orphan !== true && Array.isArray(s.items) && s.items.length > 0,
    providerXactId: s.providerXactId || null,
    notificationState: s.manualReviewNotification?.state || null,
    createdAt: s.createdAt,
    callbackAt: s.callbackAt || null,
    updatedAt: s.updatedAt,
  };
}

const REVIEW_SELECT =
  "referanceNo status pricing.total pricing.currency verification.paidAmount customer addressSnapshot.fullName addressSnapshot.phone lastError.code orphan items.kind providerXactId manualReviewNotification.state createdAt callbackAt updatedAt";

/**
 * GET /payments/paynet/review-sessions
 * Parked payments plus sessions still waiting for Paynet confirmation.
 */
export async function listPaynetReviewSessions(req, res) {
  const now = Date.now();
  const [parked, waiting] = await Promise.all([
    PaynetSession.find({ status: "manual_review" })
      .sort({ updatedAt: -1 })
      .limit(100)
      .select(REVIEW_SELECT)
      .lean(),
    PaynetSession.find({
      status: "callback_received",
      order: null,
      callbackAt: { $lte: new Date(now - RECHECK_MIN_AGE_MS) },
    })
      .sort({ callbackAt: 1 })
      .limit(50)
      .select(REVIEW_SELECT)
      .lean(),
  ]);

  return res.json({
    count: parked.length,
    sessions: parked.map(shapeReviewSession),
    waiting: waiting.map(shapeReviewSession),
  });
}

/** POST /payments/paynet/review-sessions/:id/convert */
export async function convertPaynetReviewSession(req, res) {
  const id = req.params?.id;
  if (!isValidId(id)) return res.status(400).json({ message: "Geçersiz kayıt." });

  const result = await convertReviewSessionToOrder(id, {
    adminId: req.userId || null,
    note: readNote(req),
    force: req.body?.force === true,
  });
  if (!result.ok) {
    return res.status(result.status || 500).json({
      message: result.message || "İşlem başarısız.",
      code: result.code || null,
      needsConfirmation: result.needsConfirmation === true,
    });
  }
  return res.json({ ok: true, orderId: result.orderId, alreadyDone: Boolean(result.alreadyDone) });
}

/** POST /payments/paynet/review-sessions/:id/resolve  { note } */
export async function resolvePaynetReviewSessionHandler(req, res) {
  const id = req.params?.id;
  if (!isValidId(id)) return res.status(400).json({ message: "Geçersiz kayıt." });
  const note = readNote(req);
  if (!note) {
    return res.status(400).json({ message: "Lütfen kısa bir not yazın (ör. iade edildi)." });
  }

  const resolved = await resolvePaynetReviewSession(id, { note, adminId: req.userId || null });
  if (!resolved) {
    const current = await PaynetSession.findById(id).select("status order").lean();
    const busy = current?.status === "manual_review" && !current?.order;
    return res.status(409).json({
      message: busy
        ? "Bu kayıt şu anda işleniyor, birazdan tekrar deneyin."
        : "Bu kayıt artık incelemede değil.",
    });
  }
  logger.info(
    { referanceNo: resolved.referanceNo, adminId: req.userId || null },
    "paynet: review session marked resolved"
  );

  // After the commit; a mail problem never changes the result.
  let customerNotified = false;
  try {
    const mail = await sendPaymentResolvedCustomerEmail({ session: resolved });
    customerNotified = mail?.ok === true;
  } catch (error) {
    logger.error(
      { referanceNo: resolved.referanceNo, err: error?.message || String(error) },
      "paynet: resolved-payment customer e-mail failed"
    );
  }
  return res.json({ ok: true, customerNotified });
}

const FLAGGED_FILTER = {
  flags: { $ne: null },
  "flags.resolvedAt": null,
  $or: [
    { "flags.stockShortfall.0": { $exists: true } },
    { "flags.possibleDuplicatePayment": true },
    { "flags.couponNotConsumed": { $ne: null } },
  ],
};

/** GET /payments/paynet/flagged-orders */
export async function listFlaggedOrders(req, res) {
  const orders = await Order.find(FLAGGED_FILTER)
    .sort({ createdAt: -1 })
    .limit(100)
    .select("orderNumber status total customer.fullName customer.email customer.phone flags createdAt")
    .lean();

  return res.json({
    count: orders.length,
    orders: orders.map((order) => ({
      id: String(order._id),
      orderNumber: order.orderNumber,
      status: order.status,
      total: order.total,
      customer: {
        fullName: order.customer?.fullName || "",
        email: order.customer?.email || "",
        phone: order.customer?.phone || "",
      },
      stockShortfall: (order.flags?.stockShortfall || []).map((entry) => ({
        productName: entry.productName || "",
        color: entry.color ?? null,
        size: entry.size ?? null,
        attribute: entry.attribute ?? null,
        missing: entry.missing || 0,
      })),
      possibleDuplicatePayment: order.flags?.possibleDuplicatePayment === true,
      duplicateOrderNumbers: order.flags?.duplicateOrderNumbers || [],
      couponNotConsumed: order.flags?.couponNotConsumed || null,
      createdAt: order.createdAt,
    })),
  });
}

/** POST /payments/paynet/flagged-orders/:id/resolve  { note } */
export async function resolveFlaggedOrder(req, res) {
  const id = req.params?.id;
  if (!isValidId(id)) return res.status(400).json({ message: "Geçersiz sipariş." });

  const updated = await Order.findOneAndUpdate(
    { _id: id, flags: { $ne: null }, "flags.resolvedAt": null },
    { $set: { "flags.resolvedAt": new Date(), "flags.resolvedNote": readNote(req) } },
    { new: true }
  )
    .select("orderNumber")
    .lean();
  if (!updated) return res.status(409).json({ message: "Bu sipariş için açık bir uyarı yok." });
  return res.json({ ok: true });
}
