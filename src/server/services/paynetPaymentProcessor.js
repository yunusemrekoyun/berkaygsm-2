/**
 * Single processing path for every Paynet payment signal: the server
 * callback, the browser return, the maintenance retry and the admin
 * conversion all end up here.
 *
 * Only three hard safety nets park a payment as manual_review:
 *   1. verified amount below the session total, or currency other than TRY
 *   2. reference / xact returned by Paynet does not match the session
 *   3. verified successful payment for a reference we do not know (orphan)
 * plus a session that could not be verified or finalized for 30 minutes.
 * Everything else creates the order from what the customer paid.
 *
 * Negative or unverified signals never change a session or release stock;
 * the TTL does that.
 */
import PaynetSession from "../models/PaynetSession.js";
import User from "../models/User.js";
import {
  PAYNET_CLAIMABLE_STATUSES,
  closeUnconfirmedPaynetSession,
  parkPaynetSessionForReview,
} from "./paynetSessionLifecycle.js";
import {
  VERIFICATION_OUTCOMES,
  evaluatePaidAmount,
  verifyPaynetPayment,
} from "./paynetVerification.js";
import { finalizePaidPaynetSession } from "./paynetOrderFinalizer.js";
import { sendPaymentReviewAdminEmail } from "./mail/paymentReview.js";
import { logger } from "../utils/logger.js";

export const RESULT_CODES = Object.freeze({
  ORDER_CREATED: "ORDER_CREATED",
  ALREADY_DONE: "ALREADY_DONE",
  MANUAL_REVIEW: "MANUAL_REVIEW",
  PENDING: "PENDING_VERIFICATION",
  NOT_SUCCEEDED: "PAYMENT_NOT_SUCCEEDED",
  SESSION_NOT_FOUND: "SESSION_NOT_FOUND",
  RESOLVED: "RESOLVED",
});

export const RECHECK_MIN_AGE_MS = 2 * 60 * 1000;
export const RECHECK_INTERVAL_MS = 60 * 1000;
export const UNVERIFIED_GIVE_UP_MS = 30 * 60 * 1000;
const NOTIFICATION_MAX_ATTEMPTS = 5;

const REVIEW_MESSAGES = {
  AMOUNT_MISMATCH: "Paynet'in doğruladığı tutar sipariş tutarından düşük.",
  CURRENCY_MISMATCH: "Paynet'in doğruladığı ödeme TL değil.",
  REFERENCE_MISMATCH: "Paynet kaydının referansı bu ödeme oturumuyla eşleşmiyor.",
  ORPHAN_PAYMENT: "Bu referansla açılmış bir ödeme oturumu yok, ancak Paynet ödemeyi başarılı bildiriyor.",
  PAYNET_UNVERIFIABLE: "Başarılı ödeme bildirimi geldi ancak Paynet'ten 30 dakika boyunca doğrulanamadı.",
  FINALIZE_ERROR: "Ödeme doğrulandı ancak sipariş 30 dakika boyunca oluşturulamadı.",
};

function sessionResult(session, extra = {}) {
  if (session?.order) {
    return { ok: true, code: RESULT_CODES.ALREADY_DONE, orderId: String(session.order), alreadyDone: true, ...extra };
  }
  if (session?.status === "manual_review") return { ok: false, code: RESULT_CODES.MANUAL_REVIEW, ...extra };
  if (session?.status === "resolved") return { ok: false, code: RESULT_CODES.RESOLVED, ...extra };
  if (session?.status === "success") return { ok: true, code: RESULT_CODES.ALREADY_DONE, orderId: null, alreadyDone: true, ...extra };
  return null;
}

// ─── owner notification for parked sessions ──────────────────────────────────

export async function notifyPaynetReviewIfNeeded(sessionId, { paidAmount = null } = {}) {
  if (!sessionId) return { ok: false, skipped: true };
  const claimed = await PaynetSession.findOneAndUpdate(
    {
      _id: sessionId,
      status: "manual_review",
      "manualReviewNotification.state": "pending",
      "manualReviewNotification.attemptCount": { $lt: NOTIFICATION_MAX_ATTEMPTS },
    },
    {
      $set: {
        "manualReviewNotification.state": "sending",
        "manualReviewNotification.lastAttemptAt": new Date(),
      },
      $inc: { "manualReviewNotification.attemptCount": 1 },
    },
    { new: true }
  ).lean();
  if (!claimed) return { ok: false, skipped: true };

  let result;
  try {
    const user = claimed.user
      ? await User.findById(claimed.user).select("firstName lastName email phone").lean()
      : null;
    const session = user && !claimed.customer?.email
      ? { ...claimed, customer: { ...claimed.customer, email: user.email } }
      : claimed;
    result = await sendPaymentReviewAdminEmail({ session, paidAmount });
  } catch (error) {
    result = { ok: false, error: error?.message || String(error) };
  }

  await PaynetSession.updateOne(
    { _id: sessionId },
    {
      $set: result?.ok
        ? {
            "manualReviewNotification.state": "sent",
            "manualReviewNotification.sentAt": new Date(),
            "manualReviewNotification.lastError": "",
          }
        : {
            "manualReviewNotification.state": "pending",
            "manualReviewNotification.lastError": String(result?.error || "mail-send-failed"),
          },
    }
  );
  return result;
}

async function park(session, code, { paidAmount = null, phase = "verify" } = {}) {
  const parked = await parkPaynetSessionForReview(session._id, {
    code,
    phase,
    message: REVIEW_MESSAGES[code] || "",
    set: paidAmount != null ? { "verification.paidAmount": paidAmount } : {},
  });
  if (!parked) {
    const current = await PaynetSession.findById(session._id).lean();
    return sessionResult(current) || { ok: false, code: RESULT_CODES.PENDING };
  }
  logger.error(
    { referanceNo: session.referanceNo, code, paidAmount, expected: session.pricing?.total ?? null },
    "paynet: payment parked for manual review"
  );
  await notifyPaynetReviewIfNeeded(parked._id, { paidAmount }).catch((error) =>
    logger.error({ err: error?.message, referanceNo: session.referanceNo }, "paynet: review notification failed")
  );
  return { ok: false, code: RESULT_CODES.MANUAL_REVIEW, reviewCode: code };
}

// ─── orphan payments ─────────────────────────────────────────────────────────

async function handleOrphanSuccess({ referanceNo, xactId, rawData }) {
  const reference = String(referanceNo || "").trim();
  const xact = String(xactId || "").trim();
  if (!reference && !xact) return { ok: false, code: RESULT_CODES.SESSION_NOT_FOUND };

  // Only a payment Paynet itself confirms is recorded; forged callbacks must
  // not fill the owner's inbox.
  const verification = await verifyPaynetPayment({ referanceNo: reference, xactId: xact });
  const confirmed =
    verification.outcome === VERIFICATION_OUTCOMES.VERIFIED ||
    (verification.outcome === VERIFICATION_OUTCOMES.MISMATCH && !reference);
  if (!confirmed) {
    logger.warn(
      { referanceNo: reference || null, xactId: xact || null, outcome: verification.outcome },
      "paynet: success callback for unknown reference not confirmed by Paynet"
    );
    return { ok: false, code: RESULT_CODES.SESSION_NOT_FOUND };
  }

  const recordRef = reference || `orphan_${xact}`;
  const now = new Date();
  const orphan = await PaynetSession.findOneAndUpdate(
    { referanceNo: recordRef },
    {
      $setOnInsert: {
        status: "manual_review",
        orphan: true,
        addressSnapshot: {},
        items: [],
        pricing: { currency: "TRY", total: verification.amount || 0 },
        providerXactId: verification.txnId || xact || null,
        callbackData: rawData || null,
        callbackAt: now,
        lastError: { phase: "callback", code: "ORPHAN_PAYMENT", message: REVIEW_MESSAGES.ORPHAN_PAYMENT },
        manualReviewNotification: { state: "pending", attemptCount: 0, lastAttemptAt: null, sentAt: null, lastError: "" },
      },
    },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  ).lean();

  logger.error(
    { referanceNo: recordRef, amount: verification.amount ?? null },
    "paynet: verified payment for unknown reference recorded"
  );
  await notifyPaynetReviewIfNeeded(orphan._id, { paidAmount: verification.amount ?? null }).catch((error) =>
    logger.error({ err: error?.message, referanceNo: recordRef }, "paynet: orphan notification failed")
  );
  return { ok: false, code: RESULT_CODES.MANUAL_REVIEW, reviewCode: "ORPHAN_PAYMENT" };
}

// ─── verification + finalize ─────────────────────────────────────────────────

async function recordVerification(sessionId, verification, now) {
  await PaynetSession.updateOne(
    { _id: sessionId },
    {
      $set: {
        "verification.lastAttemptAt": now,
        "verification.lastOutcome": verification.outcome,
        "verification.lastError": String(verification.error || ""),
      },
      $inc: { "verification.attempts": 1 },
    }
  );
}

/**
 * Verifies a session that reported success and creates its order.
 *
 * @returns {Promise<{ ok: boolean, code: string, orderId?: string, alreadyDone?: boolean, outcome?: string }>}
 */
export async function verifyAndFinalizePaynetSession(session, { xactId = "", now = new Date() } = {}) {
  const verification = await verifyPaynetPayment({
    referanceNo: session.referanceNo,
    xactId: xactId || session.providerXactId || "",
  });
  await recordVerification(session._id, verification, now);

  if (verification.outcome === VERIFICATION_OUTCOMES.UNAVAILABLE) {
    logger.warn(
      { referanceNo: session.referanceNo, err: verification.error },
      "paynet: payment could not be verified yet; will retry"
    );
    return { ok: false, code: RESULT_CODES.PENDING, outcome: verification.outcome };
  }
  if (verification.outcome === VERIFICATION_OUTCOMES.NOT_SUCCEEDED) {
    return { ok: false, code: RESULT_CODES.PENDING, outcome: verification.outcome };
  }
  if (verification.outcome === VERIFICATION_OUTCOMES.MISMATCH) {
    return park(session, "REFERENCE_MISMATCH");
  }

  const amountCheck = evaluatePaidAmount({
    verified: verification,
    expectedTotal: session.pricing?.total || 0,
  });
  if (!amountCheck.ok) {
    return park(session, amountCheck.code, { paidAmount: verification.amount });
  }

  const finalized = await finalizePaidPaynetSession({ sessionId: session._id, verified: verification, now });
  switch (finalized.status) {
    case "created":
      return { ok: true, code: RESULT_CODES.ORDER_CREATED, orderId: finalized.orderId, alreadyDone: false, outcome: verification.outcome };
    case "already_done":
      return { ok: true, code: RESULT_CODES.ALREADY_DONE, orderId: finalized.orderId, alreadyDone: true, outcome: verification.outcome };
    case "manual_review":
      return { ok: false, code: RESULT_CODES.MANUAL_REVIEW, outcome: verification.outcome };
    default:
      if (finalized.status === "error") {
        logger.error(
          { referanceNo: session.referanceNo, err: finalized.error?.message || String(finalized.error || "") },
          "paynet: verified payment could not be finalized yet; will retry"
        );
      }
      return { ok: false, code: RESULT_CODES.PENDING, outcome: verification.outcome, finalizeFailed: finalized.status === "error" };
  }
}

function pickProviderIds(rawData, xactId) {
  const read = (keys) => {
    for (const key of keys) {
      const value = rawData?.[key];
      if (value !== undefined && value !== null && value !== "") return String(value).trim();
    }
    return "";
  };
  return {
    providerOrderId: read(["order_id", "orderId", "payment_id", "paymentId", "mailorder_id", "mailorderId", "id"]),
    providerXactId: read(["xact_id", "transaction_id"]) || String(xactId || "").trim(),
    providerAuthorizationCode: read(["authorization_code", "auth_code"]),
  };
}

/**
 * Records that a success signal arrived (status callback_received) without
 * ever touching a session that has an order or is parked/resolved.
 */
async function recordSuccessSignal(session, { rawData, xactId, now }) {
  const ids = pickProviderIds(rawData, xactId);
  const set = {
    status: "callback_received",
    fingerprintKey: null,
    callbackData: rawData || null,
  };
  if (!session.callbackAt) set.callbackAt = now;
  for (const [key, value] of Object.entries(ids)) {
    if (value && !session[key]) set[key] = value;
  }
  return PaynetSession.findOneAndUpdate(
    { _id: session._id, order: null, status: { $in: [...PAYNET_CLAIMABLE_STATUSES] } },
    { $set: set },
    { new: true }
  ).lean();
}

/**
 * Entry point for callback and return notifications.
 *
 * @param {object} params
 * @param {object|null} params.session - resolved PaynetSession (lean) or null
 * @param {string} params.referanceNo
 * @param {boolean} params.isSucceed - what the notification claims
 * @param {string} [params.xactId]
 * @param {object} [params.rawData] - sanitized payload
 */
export async function processPaynetNotification({
  session,
  referanceNo,
  isSucceed,
  xactId = "",
  rawData = null,
  now = new Date(),
}) {
  if (!session) {
    if (!isSucceed) return { ok: false, code: RESULT_CODES.SESSION_NOT_FOUND };
    return handleOrphanSuccess({ referanceNo, xactId, rawData });
  }

  const settled = sessionResult(session);
  if (settled) return settled;

  if (!isSucceed) {
    // A declined card or an unauthenticated failure: the customer may still
    // pay on the same link, so nothing is closed or released here.
    return { ok: false, code: RESULT_CODES.NOT_SUCCEEDED };
  }

  const recorded = await recordSuccessSignal(session, { rawData, xactId, now });
  if (!recorded) {
    const current = await PaynetSession.findById(session._id).lean();
    return sessionResult(current) || { ok: false, code: RESULT_CODES.PENDING };
  }

  return verifyAndFinalizePaynetSession(recorded, { xactId, now });
}

// ─── maintenance retry ───────────────────────────────────────────────────────

/**
 * Re-checks sessions stuck in callback_received. Gives up after 30 minutes:
 * an unconfirmed payment is closed, an unverifiable or unfinalizable one is
 * parked for the owner.
 */
export async function recheckStalePaynetSessions({ now = new Date(), limit = 10 } = {}) {
  const stats = { scanned: 0, finalized: 0, parked: 0, closed: 0, waiting: 0, failed: 0 };
  const stale = await PaynetSession.find({
    status: "callback_received",
    order: null,
    callbackAt: { $lte: new Date(now.getTime() - RECHECK_MIN_AGE_MS) },
    $or: [
      { "verification.lastAttemptAt": null },
      { "verification.lastAttemptAt": { $lte: new Date(now.getTime() - RECHECK_INTERVAL_MS) } },
    ],
  })
    .sort({ callbackAt: 1 })
    .limit(Math.max(1, Number(limit) || 10))
    .lean();
  stats.scanned = stale.length;

  for (const session of stale) {
    try {
      const result = await verifyAndFinalizePaynetSession(session, { now });
      logger.info(
        { referanceNo: session.referanceNo, code: result.code, orderId: result.orderId || null, alreadyDone: Boolean(result.alreadyDone) },
        "paynet: stale session rechecked"
      );
      if (result.ok) {
        stats.finalized += 1;
        continue;
      }
      if (result.code === RESULT_CODES.MANUAL_REVIEW) {
        stats.parked += 1;
        continue;
      }
      const givenUp = new Date(session.callbackAt).getTime() <= now.getTime() - UNVERIFIED_GIVE_UP_MS;
      if (!givenUp) {
        stats.waiting += 1;
        continue;
      }
      if (result.outcome === VERIFICATION_OUTCOMES.NOT_SUCCEEDED) {
        const closed = await closeUnconfirmedPaynetSession(session._id, { now });
        if (closed.closed) stats.closed += 1;
        continue;
      }
      const code = result.finalizeFailed ? "FINALIZE_ERROR" : "PAYNET_UNVERIFIABLE";
      const parked = await park(session, code, { phase: "maintenance" });
      if (parked.code === RESULT_CODES.MANUAL_REVIEW) stats.parked += 1;
    } catch (error) {
      stats.failed += 1;
      logger.error(
        { referanceNo: session.referanceNo, err: error?.message || String(error) },
        "paynet: stale session recheck failed"
      );
    }
  }
  return stats;
}

/** Retries owner e-mails for parked sessions whose first attempt failed. */
export async function retryPendingReviewNotifications({ limit = 10 } = {}) {
  const pending = await PaynetSession.find({
    status: "manual_review",
    "manualReviewNotification.state": "pending",
    "manualReviewNotification.attemptCount": { $lt: NOTIFICATION_MAX_ATTEMPTS },
  })
    .select("_id")
    .limit(limit)
    .lean();
  for (const doc of pending) {
    await notifyPaynetReviewIfNeeded(doc._id).catch(() => null);
  }
  return pending.length;
}

// ─── admin conversion ────────────────────────────────────────────────────────

/**
 * "Siparişe çevir": the owner confirmed the payment. Idempotent; uses the
 * same snapshot finalizer. The paid amount comes from Paynet when it can be
 * confirmed, otherwise from the session total.
 */
export async function convertReviewSessionToOrder(sessionId, { adminId = null, note = "", now = new Date() } = {}) {
  const session = await PaynetSession.findById(sessionId).lean();
  if (!session) return { ok: false, status: 404, message: "Ödeme kaydı bulunamadı." };
  if (session.order) return { ok: true, orderId: String(session.order), alreadyDone: true };
  if (session.status !== "manual_review") {
    return { ok: false, status: 409, message: "Bu kayıt artık incelemede değil." };
  }
  if (session.orphan || !Array.isArray(session.items) || !session.items.length) {
    return { ok: false, status: 400, message: "Bu kayıtta sepet bilgisi yok; siparişe çevrilemez." };
  }

  const verification = await verifyPaynetPayment({
    referanceNo: session.referanceNo,
    xactId: session.providerXactId || "",
  });
  const verified =
    verification.outcome === VERIFICATION_OUTCOMES.VERIFIED
      ? verification
      : {
          txnId: session.providerXactId || session.referanceNo,
          amount: Number(session.pricing?.total || 0),
        };

  const finalized = await finalizePaidPaynetSession({
    sessionId: session._id,
    verified,
    statuses: ["manual_review"],
    review: {
      resolution: "converted",
      note: String(note || "").trim().slice(0, 1000),
      resolvedAt: now,
      resolvedBy: adminId,
    },
    now,
  });

  if (finalized.status === "created" || finalized.status === "already_done") {
    logger.info(
      { referanceNo: session.referanceNo, orderId: finalized.orderId, adminId: adminId ? String(adminId) : null },
      "paynet: review session converted to order"
    );
    return { ok: true, orderId: finalized.orderId, alreadyDone: finalized.status === "already_done" };
  }
  if (finalized.status === "busy") {
    return { ok: false, status: 409, message: "Bu kayıt şu anda işleniyor, birazdan tekrar deneyin." };
  }
  return {
    ok: false,
    status: 500,
    message: "Sipariş oluşturulamadı. Lütfen tekrar deneyin.",
  };
}
