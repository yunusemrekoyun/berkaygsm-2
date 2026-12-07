/**
 * Paynet ödeme oturumu yaşam döngüsü — tek doğruluk kaynağı.
 *
 * Stok rezervasyonunun iadesi ve "pending -> expired" geçişi yalnızca bu
 * dosyadan yapılır. Böylece initialize, bakım servisi, başarısız ödeme yolu ve
 * tek seferlik onarım script'i aynı kuralı paylaşır:
 *
 *   - Rezervasyon önce atomik olarak "talep edilir"
 *     (stockReservation.state: "reserved" -> "released", tek findOneAndUpdate),
 *     stok ancak talep başarılıysa iade edilir. Aynı oturum için iki ayrı çağrı
 *     yarışırsa yalnızca biri talebi kazanır; stok en fazla bir kez geri döner.
 *   - Transaction varsa talep + stok iadesi birlikte commit/rollback olur.
 */
import PaynetSession from "../models/PaynetSession.js";
import {
  releaseReservedStock,
  runInMongoTransaction,
} from "../controllers/orderController.js";
import { logger } from "../utils/logger.js";

export const RELEASABLE_LEAKED_STATUSES = Object.freeze(["expired", "failed"]);

function withSession(options, mongoSession) {
  return mongoSession ? { ...options, session: mongoSession } : options;
}

function resolveSessionId(sessionOrId) {
  if (!sessionOrId) return null;
  if (typeof sessionOrId === "object" && sessionOrId._id) return sessionOrId._id;
  return sessionOrId;
}

function readEntries(sessionDoc) {
  const entries = sessionDoc?.stockReservation?.entries;
  return Array.isArray(entries) ? entries : [];
}

/**
 * Oturumun rezerve stoğunu en fazla bir kez iade eder.
 *
 * @param {string|object} sessionOrId - PaynetSession belgesi veya _id
 * @param {object} [options]
 * @param {import("mongoose").ClientSession|null} [options.mongoSession]
 * @param {Date} [options.now]
 * @param {object} [options.filter] - talep sorgusuna eklenecek ek koşullar
 *   (ör. { status: { $in: ["expired", "failed"] } })
 * @returns {Promise<{ released: boolean, entries: Array }>}
 */
export async function releasePaynetSessionReservation(sessionOrId, options = {}) {
  const sessionId = resolveSessionId(sessionOrId);
  if (!sessionId) return { released: false, entries: [] };

  const { mongoSession = null, now = new Date(), filter = {} } = options;

  // Atomik talep: yalnızca state hâlâ "reserved" ise "released" yap.
  // new:false -> önceki belgeyi (entries ile) döndürür.
  const claimed = await PaynetSession.findOneAndUpdate(
    { ...filter, _id: sessionId, "stockReservation.state": "reserved" },
    {
      $set: {
        "stockReservation.state": "released",
        "stockReservation.releasedAt": now,
        "stockReservation.committedAt": null,
      },
    },
    withSession({ new: false }, mongoSession)
  ).lean();

  if (!claimed) return { released: false, entries: [] };

  const entries = readEntries(claimed);
  if (entries.length) {
    await releaseReservedStock(entries, { session: mongoSession || null });
  }

  return { released: entries.length > 0, entries };
}

/**
 * Süresi dolmuş tek bir "pending" oturumu "expired" yapar ve rezervasyonunu
 * iade eder. Idempotent: oturum artık pending değilse ya da süresi dolmamışsa
 * hiçbir şey yapmaz.
 *
 * @param {string|object} sessionOrId
 * @param {object} [options]
 * @param {Date} [options.now]
 * @returns {Promise<{ expired: boolean, released: boolean }>}
 */
export async function expirePaynetSession(sessionOrId, options = {}) {
  const sessionId = resolveSessionId(sessionOrId);
  if (!sessionId) return { expired: false, released: false };
  const now = options.now || new Date();

  const result = await runInMongoTransaction(async (mongoSession) => {
    const expiredSession = await PaynetSession.findOneAndUpdate(
      { _id: sessionId, status: "pending", expiresAt: { $lte: now } },
      {
        $set: {
          status: "expired",
          fingerprintKey: null,
          lastError: {
            phase: "initialize",
            code: "SESSION_EXPIRED",
            message: "Paynet ödeme oturumu süresi doldu.",
          },
        },
      },
      withSession({ new: true }, mongoSession)
    ).lean();

    if (!expiredSession) return { expired: false, released: false };

    const release = await releasePaynetSessionReservation(sessionId, {
      mongoSession,
      now,
    });
    return { expired: true, released: release.released };
  });

  return result || { expired: false, released: false };
}

/**
 * Süresi dolmuş pending oturumları tek tek expirePaynetSession ile kapatır.
 *
 * @param {object} [options]
 * @param {Date} [options.now]
 * @param {number} [options.limit]
 * @param {object} [options.filter] - ek seçim koşulu (ör. { fingerprintKey })
 * @returns {Promise<{ scanned: number, expired: number, released: number, failed: number }>}
 */
export async function expireDuePaynetSessions(options = {}) {
  const now = options.now || new Date();
  const limit = Math.max(1, Number(options.limit) || 25);
  const filter = options.filter || {};

  const dueSessions = await PaynetSession.find({
    ...filter,
    status: "pending",
    expiresAt: { $lte: now },
  })
    .select("_id")
    .sort({ expiresAt: 1, createdAt: 1 })
    .limit(limit)
    .lean();

  const stats = { scanned: dueSessions.length, expired: 0, released: 0, failed: 0 };

  for (const sessionDoc of dueSessions) {
    try {
      const outcome = await expirePaynetSession(sessionDoc._id, { now });
      if (outcome.expired) stats.expired += 1;
      if (outcome.released) stats.released += 1;
    } catch (error) {
      stats.failed += 1;
      logger.error(
        {
          err: error?.message || String(error),
          sessionId: sessionDoc?._id?.toString?.() || String(sessionDoc?._id || ""),
        },
        "Failed to expire Paynet session"
      );
    }
  }

  return stats;
}

/**
 * Tek seferlik onarım: kapanmış (expired/failed) ama stoğu hâlâ "reserved"
 * görünen oturumları bulur ve stoklarını iade eder.
 *
 * manual_review / callback_received / success oturumlarına dokunmaz; bu
 * oturumlarda ödeme alınmış olabilir ve stok siparişe ait olabilir.
 *
 * @param {object} [options]
 * @param {boolean} [options.dryRun=true]
 * @param {number} [options.limit=500]
 * @param {Date} [options.now]
 * @returns {Promise<{ dryRun: boolean, candidates: Array, released: number, skipped: number, failed: number }>}
 */
export async function releaseLeakedPaynetReservations(options = {}) {
  const dryRun = options.dryRun !== false;
  const limit = Math.max(1, Number(options.limit) || 500);
  const now = options.now || new Date();
  const statusFilter = { status: { $in: [...RELEASABLE_LEAKED_STATUSES] } };

  const leaked = await PaynetSession.find({
    ...statusFilter,
    "stockReservation.state": "reserved",
  })
    .select("_id referanceNo status createdAt expiresAt stockReservation")
    .sort({ createdAt: 1 })
    .limit(limit)
    .lean();

  const candidates = leaked.map((doc) => ({
    id: doc?._id?.toString?.() || String(doc?._id || ""),
    referanceNo: doc?.referanceNo || "",
    status: doc?.status || "",
    createdAt: doc?.createdAt || null,
    entries: readEntries(doc).map((entry) => ({
      productId: entry?.productId?.toString?.() || String(entry?.productId || ""),
      color: entry?.color ?? null,
      size: entry?.size ?? null,
      attribute: entry?.attribute ?? null,
      qty: Number(entry?.qty || 0),
    })),
  }));

  const report = { dryRun, candidates, released: 0, skipped: 0, failed: 0 };
  if (dryRun) return report;

  for (const candidate of candidates) {
    try {
      const outcome = await runInMongoTransaction((mongoSession) =>
        releasePaynetSessionReservation(candidate.id, {
          mongoSession,
          now,
          filter: statusFilter,
        })
      );
      if (outcome?.released) report.released += 1;
      else report.skipped += 1;
    } catch (error) {
      report.failed += 1;
      logger.error(
        { err: error?.message || String(error), sessionId: candidate.id },
        "Failed to release leaked Paynet reservation"
      );
    }
  }

  return report;
}

// ─── status transitions after a payment signal ───────────────────────────────

/**
 * Statuses a successful payment may still be applied to. A session that has
 * an order, is parked (manual_review) or was closed by an admin (resolved) is
 * never touched by automatic processing.
 */
export const PAYNET_CLAIMABLE_STATUSES = Object.freeze([
  "pending",
  "callback_received",
  "expired",
  "failed",
]);

/**
 * Same length as the finalizer's lease (paynetOrderFinalizer.js imports this
 * module, so the value lives here). While a request holds the lease nobody
 * else may change the session's status.
 */
export const PAYNET_FINALIZE_LEASE_MS = 2 * 60 * 1000;

/** Filter part: no finalize lease is held right now (or it has run out). */
export function noActiveFinalizeLease(now = new Date()) {
  return {
    $or: [
      { finalizingAt: null },
      { finalizingAt: { $lte: new Date(now.getTime() - PAYNET_FINALIZE_LEASE_MS) } },
    ],
  };
}

function buildPendingNotification() {
  return { state: "pending", attemptCount: 0, lastAttemptAt: null, sentAt: null, lastError: "" };
}

/**
 * Parks a session as manual_review. Atomic and guarded: it never overwrites a
 * session that already has an order or is no longer claimable. The stock
 * reservation stays as it is (money was taken; an admin decides).
 *
 * @returns {Promise<object|null>} the parked session, or null if not parked
 */
export async function parkPaynetSessionForReview(sessionOrId, options = {}) {
  const sessionId = resolveSessionId(sessionOrId);
  if (!sessionId) return null;
  const { code = "MANUAL_REVIEW", message = "", phase = "verify", set = {}, now = new Date() } = options;

  return PaynetSession.findOneAndUpdate(
    {
      _id: sessionId,
      order: null,
      status: { $in: [...PAYNET_CLAIMABLE_STATUSES] },
      ...noActiveFinalizeLease(now),
    },
    {
      $set: {
        ...set,
        status: "manual_review",
        fingerprintKey: null,
        finalizingAt: null,
        lastError: { phase, code, message: String(message || "") },
        manualReviewNotification: buildPendingNotification(),
      },
    },
    { new: true }
  ).lean();
}

/**
 * A success signal arrived but Paynet never confirmed the payment within the
 * retry window. If the session's own TTL is still running it goes back to
 * pending (normal expiry handles it later); otherwise it is expired and its
 * reservation is released.
 */
export async function closeUnconfirmedPaynetSession(sessionOrId, options = {}) {
  const sessionId = resolveSessionId(sessionOrId);
  if (!sessionId) return { closed: false, status: null, released: false };
  const now = options.now || new Date();
  const guard = {
    _id: sessionId,
    order: null,
    status: "callback_received",
    ...noActiveFinalizeLease(now),
  };

  const reopened = await PaynetSession.findOneAndUpdate(
    { ...guard, expiresAt: { $gt: now } },
    { $set: { status: "pending" } },
    { new: true }
  ).lean();
  if (reopened) return { closed: true, status: "pending", released: false };

  const result = await runInMongoTransaction(async (mongoSession) => {
    const expired = await PaynetSession.findOneAndUpdate(
      guard,
      {
        $set: {
          status: "expired",
          fingerprintKey: null,
          lastError: {
            phase: "verify",
            code: "PAYMENT_NOT_CONFIRMED",
            message: "Paynet ödemeyi onaylamadı.",
          },
        },
      },
      withSession({ new: true }, mongoSession)
    ).lean();
    if (!expired) return { closed: false, status: null, released: false };
    const release = await releasePaynetSessionReservation(sessionId, { mongoSession, now });
    return { closed: true, status: "expired", released: release.released };
  });
  return result || { closed: false, status: null, released: false };
}

/**
 * Admin closes a parked session without an order (e.g. after a refund). The
 * reserved stock goes back on sale.
 */
export async function resolvePaynetReviewSession(sessionOrId, options = {}) {
  const sessionId = resolveSessionId(sessionOrId);
  if (!sessionId) return null;
  const now = options.now || new Date();
  const review = {
    resolution: "resolved",
    note: String(options.note || "").trim().slice(0, 1000),
    resolvedAt: now,
    resolvedBy: options.adminId || null,
  };

  return runInMongoTransaction(async (mongoSession) => {
    const resolved = await PaynetSession.findOneAndUpdate(
      { _id: sessionId, order: null, status: "manual_review", ...noActiveFinalizeLease(now) },
      { $set: { status: "resolved", fingerprintKey: null, finalizingAt: null, review } },
      withSession({ new: true }, mongoSession)
    ).lean();
    if (!resolved) return null;
    await releasePaynetSessionReservation(sessionId, { mongoSession, now });
    return resolved;
  });
}
