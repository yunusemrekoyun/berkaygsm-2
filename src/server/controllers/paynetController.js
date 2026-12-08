import crypto from "crypto";
import { normaliseInvoiceIdentity, DEFAULT_INVOICE_IDENTITY } from "../../utils/tckn.js";
import User from "../models/User.js";
import PaynetSession from "../models/PaynetSession.js";
import Order from "../models/Order.js";
import {
  buildOrderPreparation,
  normalizeCode,
  releaseReservedStock,
  reservePreparedStock,
  roundCurrency,
} from "./orderController.js";
import { runInMongoTransaction } from "../db/transaction.js";
import { assertOpenSessionCapacity } from "../services/paynetOpenSessionLimit.js";
import { ipBucket } from "../utils/clientIp.js";
import { orderLineTotal } from "../services/order/lineTotal.js";
import { assertPaynetConfigured, getPaynetCallbackUrl, getPaynetReturnUrl } from "../config/paynet.js";
import {
  checkPaynetTransaction,
  createPaynetMailOrder,
} from "../services/paynetService.js";
import { buildOrderSnapshot } from "../services/paynetOrderFinalizer.js";
import {
  RESULT_CODES,
  processPaynetNotification,
  settleDuePendingPaynetSessions,
} from "../services/paynetPaymentProcessor.js";
import { logger } from "../utils/logger.js";

// ─── helpers ─────────────────────────────────────────────────────────────────

function fail(status, message, extra = null) {
  const error = new Error(message);
  error.status = status;
  if (extra) error.extra = extra;
  throw error;
}

function sanitizeDigits(value) {
  return String(value || "").replace(/\D+/g, "");
}

function normalizeEmail(value) {
  return String(value || "").trim().toLowerCase();
}

function normalizePhone(value) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  if (raw.startsWith("+")) {
    const digits = sanitizeDigits(raw);
    return digits ? `+${digits}` : "";
  }
  const digits = sanitizeDigits(raw);
  if (!digits) return "";
  if (digits.startsWith("90") && digits.length === 12) return `+${digits}`;
  if (digits.startsWith("0") && digits.length === 11) return `+9${digits}`;
  if (digits.length === 10) return `+90${digits}`;
  if (digits.length >= 11 && digits.length <= 15) return `+${digits}`;
  return "";
}

// Invoice identity for the order. Empty means "not given" (e-arşiv default);
// anything else must be a valid T.C. kimlik no. Validated in initialize, so by
// the time the order is built the value is already clean.
function normalizeIdentityNumber(value) {
  const result = normaliseInvoiceIdentity(value);
  return result.valid ? result.identityNumber : DEFAULT_INVOICE_IDENTITY;
}

function splitFullName(fullName) {
  const raw = String(fullName || "").trim();
  if (!raw) return { name: "Müşteri", surname: "-" };
  const parts = raw.split(/\s+/).filter(Boolean);
  if (parts.length === 1) return { name: parts[0], surname: "-" };
  return { name: parts[0], surname: parts.slice(1).join(" ") };
}

function escapeHtml(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function sendRedirect(res, location) {
  res
    .status(303)
    .setHeader("Location", location)
    .setHeader("Cache-Control", "no-store")
    .send(
      `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=${escapeHtml(
        location
      )}"></head><body>Yönlendiriliyor...</body></html>`
    );
}

function normalizeAbsoluteOrigin(value) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  try {
    return new URL(raw).origin;
  } catch {
    return "";
  }
}

function isAllowedReturnOrigin(origin) {
  const normalized = normalizeAbsoluteOrigin(origin);
  if (!normalized) return false;
  try {
    const url = new URL(normalized);
    const host = String(url.hostname || "").trim().toLowerCase();
    const allowedHosts = new Set([
      "localhost",
      "127.0.0.1",
      "ceplife.com",
      "www.ceplife.com",
      "staging.ceplife.com",
    ]);
    try {
      const config = assertPaynetConfigured();
      const configHost = normalizeAbsoluteOrigin(config.publicBaseUrl);
      if (configHost) allowedHosts.add(new URL(configHost).hostname.toLowerCase());
    } catch {
      // ignore
    }
    return allowedHosts.has(host);
  } catch {
    return false;
  }
}

function resolvePublicBaseUrl() {
  try {
    return assertPaynetConfigured().publicBaseUrl;
  } catch {
    return String(process.env.NEXT_PUBLIC_SITE_URL || "").trim();
  }
}

function resolveReturnOrigin(req) {
  const candidates = [req.headers.origin, req.headers.referer, req.headers.referrer];
  for (const candidate of candidates) {
    const normalized = normalizeAbsoluteOrigin(candidate);
    if (normalized && isAllowedReturnOrigin(normalized)) return normalized;
  }
  return resolvePublicBaseUrl();
}

/**
 * Customer-facing result URL. It only carries the opaque payment reference
 * and a fixed reason code; never an e-mail address or backend error text.
 */
export function buildResultRedirectUrl(baseUrl, { status, ref = "", reason = "" } = {}) {
  const base = String(baseUrl || resolvePublicBaseUrl()).replace(/\/+$/, "");
  const url = new URL(`${base}/checkout/success`);
  if (status) url.searchParams.set("status", status);
  if (ref) url.searchParams.set("ref", String(ref).trim());
  if (reason) url.searchParams.set("reason", reason);
  return url.toString();
}

function redirectForResult(baseUrl, result, ref) {
  if (result?.ok && result?.orderId) {
    return buildResultRedirectUrl(baseUrl, { status: "paid", ref });
  }
  switch (result?.code) {
    case RESULT_CODES.MANUAL_REVIEW:
    case RESULT_CODES.RESOLVED:
      return buildResultRedirectUrl(baseUrl, { status: "review", ref });
    case RESULT_CODES.NOT_SUCCEEDED:
      return buildResultRedirectUrl(baseUrl, { status: "failed", ref, reason: "failed" });
    case RESULT_CODES.SESSION_NOT_FOUND:
      return buildResultRedirectUrl(baseUrl, { status: "failed", reason: "not_found" });
    default:
      return buildResultRedirectUrl(baseUrl, { status: "pending", ref });
  }
}

function buildPaynetReturnUrl(baseUrl, referanceNo, status = "success") {
  const base = String(baseUrl || resolvePublicBaseUrl()).replace(/\/+$/, "");
  const url = new URL(`${base}/api/payments/paynet/return`);
  if (referanceNo) {
    url.searchParams.set("ref", String(referanceNo).trim());
  }
  if (status) {
    url.searchParams.set("status", String(status).trim().toLowerCase());
  }
  return url.toString();
}

function buildReferanceNo() {
  return `pn_${crypto.randomBytes(12).toString("hex")}`;
}

function normalizePricingSnapshot(pricing) {
  if (!pricing || typeof pricing !== "object") return null;
  return {
    currency: String(pricing.currency || "TRY").trim().toUpperCase(),
    subtotal: roundCurrency(Number(pricing.subtotal || 0)),
    shipping: roundCurrency(Number(pricing.shipping || 0)),
    discountAmount: roundCurrency(Number(pricing.discountAmount || 0)),
    total: roundCurrency(Number(pricing.total || 0)),
  };
}

function normalizeCustomerSnapshot(customerSnapshot) {
  if (!customerSnapshot || typeof customerSnapshot !== "object") return null;
  return {
    fullName: String(customerSnapshot.fullName || "").trim(),
    email: normalizeEmail(customerSnapshot.email),
    phone: String(customerSnapshot.phone || "").trim(),
    isGuest: customerSnapshot.isGuest === true,
  };
}

function normalizeSessionItems(orderItems = []) {
  return orderItems.map((item) => ({
    kind: item.kind === "set" ? "set" : "product",
    id: item.ref,
    qty: Math.max(1, Number(item.qty || 1) || 1),
    variant: item.variant
      ? {
          color: item.variant.color ?? null,
          size: item.variant.size ?? null,
          attribute: item.variant.attribute ?? null,
        }
      : null,
    selections: Array.isArray(item.selections)
      ? item.selections.map((s) => ({
          productId: s.productId,
          color: s.color ?? null,
          size: s.size ?? null,
          attribute: s.attribute ?? null,
          qtyInSet: Math.max(1, Number(s.qtyInSet || 1) || 1),
        }))
      : [],
  }));
}

function normalizeSortedItems(items = []) {
  return [...(Array.isArray(items) ? items : [])]
    .map((item) => ({
      kind: item?.kind === "set" ? "set" : "product",
      id: String(item?.id || item?.ref || "").trim(),
      qty: Math.max(1, Number(item?.qty || 1) || 1),
      variant: item?.variant
        ? {
            color: item.variant.color ?? null,
            size: item.variant.size ?? null,
            attribute: item.variant.attribute ?? null,
          }
        : null,
      // Set selections decide which stock is held and what is shipped.
      selections: (Array.isArray(item?.selections) ? item.selections : [])
        .map((s) => ({
          productId: String(s?.productId || ""),
          color: s?.color ?? null,
          size: s?.size ?? null,
          attribute: s?.attribute ?? null,
          qtyInSet: Math.max(1, Number(s?.qtyInSet || 1) || 1),
        }))
        .sort((a, b) =>
          `${a.productId}|${a.color}|${a.size}|${a.attribute}`.localeCompare(
            `${b.productId}|${b.color}|${b.size}|${b.attribute}`
          )
        ),
    }))
    .sort((a, b) => `${a.kind}${a.id}`.localeCompare(`${b.kind}${b.id}`));
}

function buildFingerprintKey({ userId, customerSnapshot, addressSnapshot, items, couponCode, pricing }) {
  const payload = {
    userId: String(userId || "").trim(),
    email: normalizeEmail(customerSnapshot?.email),
    address: {
      fullName: String(addressSnapshot?.fullName || "").trim(),
      city: String(addressSnapshot?.city || "").trim(),
      district: String(addressSnapshot?.district || "").trim(),
      postalCode: String(addressSnapshot?.postalCode || "").trim(),
      addressLine: String(addressSnapshot?.addressLine || "").trim(),
    },
    items: normalizeSortedItems(items),
    couponCode: normalizeCode(couponCode || ""),
    pricing: normalizePricingSnapshot(pricing),
  };
  return crypto.createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

function buildReservationState(sessionDoc, overrides = {}) {
  const current =
    sessionDoc?.stockReservation && typeof sessionDoc.stockReservation === "object"
      ? sessionDoc.stockReservation.toObject?.() || sessionDoc.stockReservation
      : {};

  const pick = (key, fallback = null) =>
    Object.prototype.hasOwnProperty.call(overrides, key)
      ? overrides[key]
      : current?.[key] ?? fallback;

  return {
    state: pick("state", "none"),
    entries: Array.isArray(pick("entries", [])) ? pick("entries", []) : [],
    reservedAt: pick("reservedAt", null),
    releasedAt: pick("releasedAt", null),
    committedAt: pick("committedAt", null),
  };
}

function isDuplicateKeyError(error) {
  return Number(error?.code) === 11000;
}

export const LEGAL_CONSENT_REQUIRED_MESSAGE =
  "Ön bilgilendirme formu ve mesafeli satış sözleşmesini onaylamanız gerekiyor.";

/**
 * The checkout must send { accepted: true, version } for the pre-information
 * form and distance sales contract. Returns null when not accepted.
 */
export function parseLegalConsent(value) {
  if (!value || typeof value !== "object") return null;
  if (value.accepted !== true) return null;
  const version = String(value.version ?? "").trim().slice(0, 64);
  return version ? { version } : null;
}

async function loadCustomer({ userId, customerSnapshot = null }) {
  const normalized = normalizeCustomerSnapshot(customerSnapshot);

  if (userId) {
    const user = await User.findById(userId).select(
      "firstName lastName email phone"
    );
    if (!user) fail(404, "Kullanıcı bulunamadı");
    return {
      user,
      customer: {
        fullName: `${user.firstName || ""} ${user.lastName || ""}`.trim() || normalized?.fullName || "",
        email: normalizeEmail(user.email),
        phone: String(user.phone || normalized?.phone || "").trim(),
        isGuest: false,
      },
    };
  }

  if (!normalized?.fullName || !normalized?.email || !normalized?.phone) {
    fail(400, "Misafir ödeme için ad soyad, e-posta ve telefon gerekli");
  }

  return {
    user: null,
    customer: { ...normalized, isGuest: true },
  };
}

export const PRICE_CHANGED_MESSAGE =
  "Sepetinizdeki fiyatlar güncellendi. Lütfen sözleşmeyi ve toplamı tekrar kontrol edin.";

/**
 * Returns { expectedTotal, total } when the client sent the total it showed
 * and the server's total differs by more than a kuruş; null otherwise.
 */
export function comparePreparedTotal(expectedTotal, summary) {
  if (expectedTotal === undefined || expectedTotal === null || expectedTotal === "") {
    return null;
  }
  const expected = Number(expectedTotal);
  const total = Number(summary?.total);
  if (!Number.isFinite(expected) || !Number.isFinite(total)) return null;
  if (Math.abs(expected - total) <= 0.01) return null;
  return { expectedTotal: expected, total };
}

async function loadOwnReservedStockEntries({ userId = null, guestEmail = "" }) {
  const email = normalizeEmail(guestEmail);
  if (!userId && !email) return [];
  const owner = userId ? { user: userId } : { user: null, "customer.email": email };
  const sessions = await PaynetSession.find({
    ...owner,
    status: "pending",
    order: null,
    "stockReservation.state": "reserved",
  })
    .select("stockReservation")
    .lean();
  return (sessions || []).flatMap((session) =>
    Array.isArray(session?.stockReservation?.entries)
      ? session.stockReservation.entries
      : []
  );
}

const PAID_CART_MESSAGE =
  "Bu sepet için ödemeniz alınmış görünüyor. Lütfen siparişlerinizi kontrol edin.";
// How far back a paid-but-unfinished session for the same cart blocks a new link.
const PAID_CART_LOOKBACK_MS = 24 * 60 * 60 * 1000;

// ─── exported handlers ────────────────────────────────────────────────────────

export async function initializePaynetPayment(req, res) {
  let referanceNo = "";
  let fingerprintKey = "";
  let paynetResult = null;

  try {
    const config = assertPaynetConfigured();
    const legalConsent = parseLegalConsent(req.body?.legalConsent);
    if (!legalConsent) {
      fail(400, LEGAL_CONSENT_REQUIRED_MESSAGE);
    }
    const identityNumber = String(req.body?.identityNumber || "").trim();
    const identityCheck = normaliseInvoiceIdentity(identityNumber);
    if (!identityCheck.valid) {
      fail(400, identityCheck.message || "Geçerli bir T.C. kimlik numarası girin veya alanı boş bırakın.");
    }
    const couponCode = normalizeCode(req.body?.couponCode || "");
    const note = String(req.body?.note || "").trim();
    const guestCustomer = normalizeCustomerSnapshot(req.body?.guestCustomer || null);
    const isGuestCheckout = !req.userId;
    // Guest checkout never sends a token. A Bearer token that did not resolve
    // to a user (usually expired) must not fall back to guest checkout: a 401
    // lets the client refresh the session and retry.
    const sentBearer = /^Bearer\s+\S/i.test(String(req.headers?.authorization || ""));
    if (isGuestCheckout && sentBearer) {
      fail(401, "Oturumunuzun süresi doldu, lütfen tekrar deneyin");
    }

    if (isGuestCheckout) {
      if (req.body?.addressId) {
        fail(400, "Misafir ödeme için kayıtlı adres kullanılamaz");
      }
      if (!guestCustomer?.fullName || !guestCustomer?.email || !guestCustomer?.phone) {
        fail(400, "Misafir ödeme için ad soyad, e-posta ve telefon gerekli");
      }
      if (couponCode) {
        fail(401, "Kupon kullanmak için giriş yapmalısınız");
      }
    }

    const preparationInput = {
      userId: req.userId || null,
      addressId: req.body?.addressId,
      addressSnapshot: req.body?.addressSnapshot || null,
      items: req.body?.items || [],
      couponCode: couponCode || null,
    };
    // Stock held by the caller's own open sessions counts as available here,
    // so paying again for the same cart reaches the session reuse below
    // instead of failing on stock the customer is holding.
    const ownReservedEntries = await loadOwnReservedStockEntries({
      userId: req.userId || null,
      guestEmail: guestCustomer?.email || "",
    });
    const prepared = await buildOrderPreparation({
      ...preparationInput,
      reservedStockEntries: ownReservedEntries,
    });

    // The checkout summary and the accepted contract show the client's total;
    // never charge a different amount than the one the customer agreed to.
    const priceChange = comparePreparedTotal(req.body?.expectedTotal, prepared.summary);
    if (priceChange) {
      logger.warn(
        { userId: req.userId || null, ...priceChange },
        "paynet: initialize rejected, cart total changed"
      );
      return res.status(409).json({
        code: "PRICE_CHANGED",
        message: PRICE_CHANGED_MESSAGE,
        summary: prepared.summary,
      });
    }

    const sessionItems = normalizeSessionItems(prepared.details.orderItems);
    fingerprintKey = buildFingerprintKey({
      userId: req.userId || null,
      customerSnapshot: guestCustomer,
      addressSnapshot: prepared.details.addressSnap,
      items: sessionItems,
      couponCode,
      pricing: prepared.summary,
    });

    const now = new Date();
    const ttlMs = config.sessionTtlMinutes * 60 * 1000;

    // Reuse an active session with same fingerprint
    const existingSession = await PaynetSession.findOne({
      fingerprintKey,
      status: "pending",
      order: null,
      expiresAt: { $gt: now },
    })
      .sort({ createdAt: -1 })
      .lean();

    if (existingSession?.paymentUrl) {
      // Same amount and stock, so the link stays; details that do not change
      // either (T.C. kimlik, note, phone, consent) are taken from this request.
      await PaynetSession.updateOne(
        { _id: existingSession._id, status: "pending", order: null },
        {
          $set: {
            identityNumber: normalizeIdentityNumber(identityNumber),
            note,
            "addressSnapshot.phone": String(prepared.details.addressSnap?.phone || "").trim(),
            ...(isGuestCheckout && guestCustomer
              ? { "customer.fullName": guestCustomer.fullName, "customer.phone": guestCustomer.phone }
              : {}),
            legalConsent: {
              version: legalConsent.version,
              acceptedAt: now,
              ip: String(req.ip || "").slice(0, 64),
            },
          },
        }
      );
      return res.json({
        payment: {
          provider: "paynet",
          mode: config.sandbox ? "sandbox" : "live",
          paymentUrl: existingSession.paymentUrl,
          reused: true,
        },
        sessionId: String(existingSession._id),
        summary: prepared.summary,
      });
    }

    // Bu sepetin süresi dolmuş pending oturumunu kapat (stok iadesi dahil) ki
    // fingerprintKey serbest kalsın ve kullanıcı yeniden deneyebilsin. Diğer
    // süresi dolmuş oturumları bakım servisi aynı merkezi fonksiyonla kapatır.
    // Runs before the stock check below so a unit only that session held is
    // free again for this customer.
    // Paynet is asked first: the earlier session may have been paid although
    // its callback never arrived.
    const settled = await settleDuePendingPaynetSessions({
      now,
      filter: { fingerprintKey },
      throttle: false,
    });
    if (settled.finalized || settled.parked || settled.paidSeen) {
      fail(409, PAID_CART_MESSAGE);
    }
    // An earlier session for this cart that Paynet showed as paid but whose
    // order is not written yet (or is parked) no longer holds fingerprintKey.
    const paidEarlier = await PaynetSession.exists({
      lastFingerprintKey: fingerprintKey,
      status: { $in: ["callback_received", "manual_review"] },
      order: null,
      createdAt: { $gte: new Date(now.getTime() - PAID_CART_LOOKBACK_MS) },
    });
    if (paidEarlier) {
      fail(409, PAID_CART_MESSAGE);
    }
    if (settled.waiting || settled.failed) {
      fail(503, "Ödeme sağlayıcısına şu anda ulaşılamıyor, lütfen biraz sonra tekrar deneyin.");
    }

    // A new session needs its own stock: check again without the caller's
    // open reservations (the reservation below is atomic either way, this just
    // fails before a Paynet link is created).
    if (ownReservedEntries.length) {
      await buildOrderPreparation(preparationInput);
    }

    // Every pending session holds stock; cap open sessions per customer and
    // bursts per IP so a script cannot reserve the whole stock.
    const clientIp = String(req.ip || "").slice(0, 64);
    await assertOpenSessionCapacity({
      Model: PaynetSession,
      now,
      userId: req.userId || null,
      guestEmail: guestCustomer?.email || "",
      ip: clientIp,
    });

    const { user, customer } = await loadCustomer({
      userId: req.userId || null,
      customerSnapshot: guestCustomer,
    });

    const phone = normalizePhone(
      prepared.details.addressSnap?.phone || customer?.phone || user?.phone || ""
    );
    if (!phone) {
      fail(400, "Teslimat adresinde geçerli bir telefon numarası gerekli");
    }

    const email = normalizeEmail(user?.email || customer?.email || "");
    if (!email) {
      fail(400, "Geçerli bir e-posta adresi gerekli");
    }

    const nameParts = splitFullName(
      customer?.fullName || prepared.details.addressSnap?.fullName || ""
    );

    referanceNo = buildReferanceNo();
    const confirmationUrl = getPaynetCallbackUrl();
    const returnUrl = getPaynetReturnUrl();
    const successUrl = buildPaynetReturnUrl(resolvePublicBaseUrl(), referanceNo, "success");
    const errorUrl = buildPaynetReturnUrl(resolvePublicBaseUrl(), referanceNo, "failed");

    // Call Paynet API BEFORE the MongoDB transaction. External HTTP calls must
    // not be made inside a transaction because they extend lock duration and
    // cannot be rolled back on DB error.
    paynetResult = await createPaynetMailOrder({
      referenceNo: referanceNo,
      referanceNo,
      amount: prepared.summary.total,
      currency: prepared.summary.currency || "TRY",
      confirmationUrl,
      returnUrl,
      successUrl,
      errorUrl,
      ratioCode: config.ratioCode,
      addCommissionToAmount: config.addCommissionToAmount,
      agentId: config.agentId,
      posType: config.posType,
      installments: config.installments,
      noInstallment: config.noInstallment,
      multiPayment: config.multiPayment,
      buyer: {
        name: nameParts.name,
        surname: nameParts.surname,
        email,
        phone,
      },
      address: {
        addressLine: prepared.details.addressSnap?.addressLine || "-",
        city: prepared.details.addressSnap?.city || "-",
        postalCode: prepared.details.addressSnap?.postalCode || "34000",
      },
      description: `CepLife sipariş #${referanceNo}`,
    });

    const paynetSession = await runInMongoTransaction(async (mongoSession, tx) => {
      const reservationResult = await reservePreparedStock(prepared.details, {
        session: mongoSession,
      });
      const reservationEntries = reservationResult.stockEntries;
      const createdAt = new Date();

      try {
        const [createdSession] = await PaynetSession.create(
          [
            {
              referanceNo,
              mode: config.sandbox ? "sandbox" : "live",
              status: "pending",
              fingerprintKey,
              lastFingerprintKey: fingerprintKey,
              user: req.userId || null,
              customer,
              identityNumber: normalizeIdentityNumber(identityNumber),
              paymentUrl: paynetResult.paymentUrl,
              addressSnapshot: prepared.details.addressSnap,
              items: sessionItems,
              orderSnapshot: buildOrderSnapshot(prepared.details),
              legalConsent: {
                version: legalConsent.version,
                acceptedAt: createdAt,
                ip: clientIp,
              },
              ipBucket: ipBucket(clientIp),
              couponCode: couponCode || null,
              note,
              pricing: {
                currency: prepared.summary.currency,
                subtotal: prepared.summary.subtotal,
                shipping: prepared.summary.shipping,
                discountAmount: prepared.summary.discountAmount,
                total: prepared.summary.total,
              },
              stockReservation: buildReservationState(null, {
                state: reservationEntries.length ? "reserved" : "none",
                entries: reservationEntries,
                reservedAt: reservationEntries.length ? createdAt : null,
              }),
              expiresAt: new Date(createdAt.getTime() + ttlMs),
            },
          ],
          mongoSession ? { session: mongoSession } : {}
        );

        return createdSession;
      } catch (error) {
        if (!tx?.atomic && reservationEntries.length) {
          await releaseReservedStock(reservationEntries);
        }

        // Race condition: another request created a session with the same
        // fingerprint at the same time. The transaction is aborted by now, so
        // the lookup happens outside it (below).
        if (isDuplicateKeyError(error)) {
          throw Object.assign(new Error("PAYNET_SESSION_DUPLICATE"), {
            paynetDuplicate: true,
            cause: error,
          });
        }

        throw error;
      }
    }).catch(async (error) => {
      if (!error?.paynetDuplicate) throw error;
      const existing = await PaynetSession.findOne({
        fingerprintKey,
        status: "pending",
        order: null,
        expiresAt: { $gt: new Date() },
      })
        .sort({ createdAt: -1 })
        .lean();
      if (!existing?.paymentUrl) throw error.cause || error;
      logger.warn(
        { referanceNo, fingerprintKey, orphanPaymentUrl: paynetResult?.paymentUrl || null },
        "paynet: duplicate initialize, reusing existing session"
      );
      return { ...existing, reused: true };
    });

    return res.json({
      payment: {
        provider: "paynet",
        mode: config.sandbox ? "sandbox" : "live",
        paymentUrl: paynetSession.paymentUrl,
        reused: paynetSession.reused === true,
      },
      sessionId: String(paynetSession._id),
      summary: prepared.summary,
    });
  } catch (error) {
    const status = error?.status || 500;
    const logPayload = {
      err: {
        name: error?.name || "Error",
        message: error?.message || String(error),
        code: error?.code || null,
        stack: error?.stack || null,
      },
      status,
      referanceNo: referanceNo || null,
      userId: req.userId || null,
      isGuestCheckout: !req.userId,
      fingerprintKey: fingerprintKey || null,
      paynetPaymentUrlObtained: Boolean(paynetResult?.paymentUrl),
    };
    if (status >= 500 || paynetResult?.paymentUrl) {
      logger.error(logPayload, "paynet: initialize failed");
    } else {
      logger.warn(logPayload, "paynet: initialize rejected");
    }

    if (error?.status) {
      const payload = {
        message: error.publicMessage || error.message || "Ödeme başlatılamadı",
      };
      if (error.extra) payload.details = error.extra;
      return res.status(error.status).json(payload);
    }
    return res.status(500).json({ message: error.message || "Ödeme başlatılamadı" });
  }
}

// ─── shared callback logic ────────────────────────────────────────────────────

function normalizeCallbackSource(source) {
  const raw = source && typeof source === "object" ? source : {};
  const normalized = { ...raw };

  for (const [key, value] of Object.entries(raw)) {
    const cleaned = String(key || "").replace(/^amp;/i, "").trim();
    if (cleaned && normalized[cleaned] === undefined) {
      normalized[cleaned] = value;
    }
  }

  return normalized;
}

function sanitizePaynetCallbackPayload(source) {
  const normalized = normalizeCallbackSource(source);
  const sanitized = { ...normalized };

  if (Object.prototype.hasOwnProperty.call(sanitized, "card_holder")) {
    delete sanitized.card_holder;
  }
  if (Object.prototype.hasOwnProperty.call(sanitized, "card_number")) {
    delete sanitized.card_number;
  }

  return sanitized;
}

function readCallbackParam(req, keys) {
  const list = Array.isArray(keys) ? keys : [keys];
  const sources = [req.body, req.query];
  for (const source of sources) {
    const normalizedSource = normalizeCallbackSource(source);
    for (const key of list) {
      const value = normalizedSource?.[key];
      if (value !== undefined && value !== null && value !== "") {
        return value;
      }
    }
  }
  return undefined;
}

function readCallbackParamFromSource(source, keys) {
  const list = Array.isArray(keys) ? keys : [keys];
  const normalizedSource = normalizeCallbackSource(source);
  for (const key of list) {
    const value = normalizedSource?.[key];
    if (value !== undefined && value !== null && value !== "") {
      return value;
    }
  }
  return undefined;
}

function parseReferenceNo(req) {
  return String(
    readCallbackParam(req, [
      "reference_no",
      "referance_no",
      "referenceNo",
      "referanceNo",
      "ref",
    ]) || ""
  ).trim();
}

function parseIsSucceed(req) {
  const explicit = readCallbackParam(req, [
    "is_succeed",
    "isSucceed",
    "success",
  ]);
  if (explicit !== undefined) {
    if (explicit === true || explicit === 1) return true;
    const normalized = String(explicit).trim().toLowerCase();
    return ["true", "1", "yes", "ok", "success", "successful"].includes(
      normalized
    );
  }

  const status = String(readCallbackParam(req, "status") || "")
    .trim()
    .toLowerCase();
  if (status) {
    if (["success", "successful", "paid", "ok"].includes(status)) return true;
    if (["failed", "error", "cancelled", "canceled"].includes(status)) return false;
  }

  const code = String(readCallbackParam(req, "code") || "").trim();
  if (code) {
    if (["0", "00", "000"].includes(code)) return true;
    if (!["0", "00", "000"].includes(code)) return false;
  }

  // Official Paynet confirmation callback includes xact_id on successful payment.
  return Boolean(readCallbackParam(req, ["xact_id", "transaction_id"]));
}

function hasReturnErrorSignal(req) {
  return Boolean(
    readCallbackParam(req, [
      "paynet_error_id",
      "paynet_error_message",
      "bank_error_id",
      "bank_error_message",
    ])
  );
}

function isBrowserRequest(req) {
  return String(req.headers.accept || "").includes("text/html");
}

function hasCallbackAmount(req) {
  return (
    readCallbackParam(req, ["amount", "paid_amount", "total_amount"]) !== undefined
  );
}

function shouldProcessReturnPayload(req) {
  const hasExplicitSuccessSignal =
    readCallbackParam(req, ["is_succeed", "isSucceed"]) !== undefined;
  const hasTxnSignal =
    readCallbackParam(req, [
      "xact_id",
      "transaction_id",
      "authorization_code",
      "auth_code",
    ]) !== undefined;

  // Plain return URLs like ?ref=...&status=success are not enough to finalize
  // an order safely. We only finalize from the browser redirect when Paynet also
  // gives the amount and a concrete success signal.
  return hasCallbackAmount(req) && (hasExplicitSuccessSignal || hasTxnSignal);
}

function normalizePaynetReference(row) {
  return String(
    row?.reference_no || row?.agent_reference || row?.referenceNo || ""
  )
    .trim()
    .toLowerCase();
}

function parseProviderOrderIdFromSource(source) {
  return String(
    readCallbackParamFromSource(source, [
      "order_id",
      "orderId",
      "payment_id",
      "paymentId",
      "mailorder_id",
      "mailorderId",
      "id",
    ]) || ""
  ).trim();
}

function parseProviderXactIdFromSource(source) {
  return String(
    readCallbackParamFromSource(source, ["xact_id", "transaction_id"]) || ""
  ).trim();
}

function parseProviderAuthorizationCodeFromSource(source) {
  return String(
    readCallbackParamFromSource(source, [
      "authorization_code",
      "auth_code",
    ]) || ""
  ).trim();
}

async function resolvePaynetSessionFromCallback({ referanceNo, rawData }) {
  const normalizedReferenceNo = String(referanceNo || "").trim();
  if (normalizedReferenceNo) {
    const sessionByReference = await PaynetSession.findOne({
      referanceNo: normalizedReferenceNo,
    }).lean();
    if (sessionByReference) {
      return {
        session: sessionByReference,
        referanceNo: sessionByReference.referanceNo,
        lookup: "reference_no",
      };
    }
  }

  const providerXactId = parseProviderXactIdFromSource(rawData);
  if (providerXactId) {
    const sessionByXact = await PaynetSession.findOne({ providerXactId }).lean();
    if (sessionByXact) {
      return {
        session: sessionByXact,
        referanceNo: sessionByXact.referanceNo,
        lookup: "provider_xact_id",
      };
    }
  }

  const providerOrderId = parseProviderOrderIdFromSource(rawData);
  if (providerOrderId) {
    const sessionByOrderId = await PaynetSession.findOne({ providerOrderId }).lean();
    if (sessionByOrderId) {
      return {
        session: sessionByOrderId,
        referanceNo: sessionByOrderId.referanceNo,
        lookup: "provider_order_id",
      };
    }
  }

  const providerAuthorizationCode =
    parseProviderAuthorizationCodeFromSource(rawData);
  if (providerAuthorizationCode) {
    const sessionByAuthorizationCode = await PaynetSession.findOne({
      providerAuthorizationCode,
    }).lean();
    if (sessionByAuthorizationCode) {
      return {
        session: sessionByAuthorizationCode,
        referanceNo: sessionByAuthorizationCode.referanceNo,
        lookup: "provider_authorization_code",
      };
    }
  }

  if (providerXactId) {
    try {
      const { row } = await checkPaynetTransaction({ xactId: providerXactId });
      const resolvedReferenceNo = String(
        normalizePaynetReference(row) || ""
      ).trim();

      if (resolvedReferenceNo) {
        const sessionFromTransaction = await PaynetSession.findOne({
          referanceNo: resolvedReferenceNo,
        }).lean();
        if (sessionFromTransaction) {
          return {
            session: sessionFromTransaction,
            referanceNo: sessionFromTransaction.referanceNo,
            lookup: "transaction_check_xact_id",
          };
        }
      }
    } catch (error) {
      logger.warn(
        {
          referanceNo: normalizedReferenceNo || null,
          providerXactId,
          error: error?.message || error,
        },
        "paynet: callback session resolution via transaction check failed"
      );
    }
  }

  return {
    session: null,
    referanceNo: normalizedReferenceNo,
    lookup: null,
  };
}

function logProcessingResult(source, referanceNo, result) {
  const payload = {
    source,
    referanceNo: referanceNo || null,
    code: result?.code || null,
    orderId: result?.orderId || null,
    alreadyDone: Boolean(result?.alreadyDone),
  };
  if (result?.ok) {
    logger.info(payload, "paynet: payment processed");
  } else if (result?.code === RESULT_CODES.MANUAL_REVIEW) {
    logger.error(payload, "paynet: payment processed");
  } else {
    logger.warn(payload, "paynet: payment processed");
  }
}

// ─── exported handlers ────────────────────────────────────────────────────────

/**
 * Server-to-server notification from Paynet (POST).
 * Returns 200 JSON so Paynet knows the notification was received.
 * Also handles browser POST redirects for compatibility (sends redirect instead of JSON).
 */
export async function handlePaynetCallback(req, res) {
  const rawData = sanitizePaynetCallbackPayload({ ...(req.body || {}), ...(req.query || {}) });
  logger.info(
    {
      method: req.method,
      payload: rawData,
      headers: { "content-type": req.headers["content-type"], accept: req.headers.accept, "user-agent": req.headers["user-agent"] },
    },
    "paynet: callback received"
  );

  const referanceNo = parseReferenceNo(req);
  const baseUrl = resolvePublicBaseUrl();
  const resolved = await resolvePaynetSessionFromCallback({ referanceNo, rawData });
  const resolvedReferanceNo = String(resolved?.referanceNo || referanceNo || "").trim();

  let result;
  try {
    result = await processPaynetNotification({
      session: resolved?.session || null,
      referanceNo: resolvedReferanceNo,
      isSucceed: parseIsSucceed(req),
      xactId: parseProviderXactIdFromSource(rawData),
      rawData,
    });
  } catch (error) {
    logger.error(
      { referanceNo: resolvedReferanceNo || null, err: error?.message || String(error) },
      "paynet: callback processing failed"
    );
    result = { ok: false, code: "ERROR" };
  }
  logProcessingResult("callback", resolvedReferanceNo, result);

  if (isBrowserRequest(req)) {
    return sendRedirect(res, redirectForResult(baseUrl, result, resolvedReferanceNo));
  }
  // A processing error (e.g. database unreachable) is not a delivered
  // notification: answer 5xx so Paynet can retry it.
  return res.status(result?.code === "ERROR" ? 500 : 200).json({
    ok: Boolean(result?.ok),
    code: result?.code || "ERROR",
    orderId: result?.orderId || null,
  });
}

async function readSettledRedirect(baseUrl, referanceNo) {
  const session = await PaynetSession.findOne({ referanceNo }).select("status order").lean();
  if (!session) return { session: null, location: null };
  if (session.order) {
    return { session, location: buildResultRedirectUrl(baseUrl, { status: "paid", ref: referanceNo }) };
  }
  if (session.status === "manual_review" || session.status === "resolved") {
    return { session, location: buildResultRedirectUrl(baseUrl, { status: "review", ref: referanceNo }) };
  }
  return { session, location: null };
}

/**
 * Browser return handler — Paynet redirects the customer's browser here after
 * payment. A failure or cancel signal here is unauthenticated, so it never
 * changes the session or releases stock; the customer may still pay on the
 * same link and the TTL frees the reservation otherwise.
 */
export async function handlePaynetReturn(req, res) {
  logger.info(
    {
      method: req.method,
      query: sanitizePaynetCallbackPayload(req.query),
      body: sanitizePaynetCallbackPayload(req.body),
    },
    "paynet: return received"
  );

  const referanceNo = parseReferenceNo(req);
  const baseUrl = resolvePublicBaseUrl();
  const returnStatus = String(readCallbackParam(req, "status") || "")
    .trim()
    .toLowerCase();
  const hasXactId =
    readCallbackParam(req, ["xact_id", "transaction_id"]) !== undefined;

  if (!referanceNo) {
    logProcessingResult("return", "", { ok: false, code: RESULT_CODES.SESSION_NOT_FOUND });
    return sendRedirect(res, buildResultRedirectUrl(baseUrl, { status: "failed", reason: "missing_ref" }));
  }

  const settled = await readSettledRedirect(baseUrl, referanceNo);
  if (settled.location) {
    logProcessingResult("return", referanceNo, {
      ok: Boolean(settled.session?.order),
      code: settled.session?.order ? RESULT_CODES.ALREADY_DONE : RESULT_CODES.MANUAL_REVIEW,
      orderId: settled.session?.order ? String(settled.session.order) : null,
      alreadyDone: true,
    });
    return sendRedirect(res, settled.location);
  }
  if (!settled.session) {
    logProcessingResult("return", referanceNo, { ok: false, code: RESULT_CODES.SESSION_NOT_FOUND });
    return sendRedirect(res, buildResultRedirectUrl(baseUrl, { status: "failed", reason: "not_found" }));
  }

  const isFailureSignal =
    ["failed", "error", "cancelled", "canceled"].includes(returnStatus) ||
    (hasReturnErrorSignal(req) && !hasXactId);
  const isCancel = !hasXactId && !returnStatus;
  if (isFailureSignal || isCancel) {
    const reason = isCancel || ["cancelled", "canceled"].includes(returnStatus) ? "cancelled" : "failed";
    logProcessingResult("return", referanceNo, { ok: false, code: RESULT_CODES.NOT_SUCCEEDED });
    // The browser signal is unverified: keep the opaque ref so the result page
    // can still pick up a payment the server callback confirms later.
    return sendRedirect(res, buildResultRedirectUrl(baseUrl, { status: "failed", ref: referanceNo, reason }));
  }

  // Paynet may also put the result on the return URL (single-callback setups).
  if (shouldProcessReturnPayload(req)) {
    const rawData = sanitizePaynetCallbackPayload({ ...(req.body || {}), ...(req.query || {}) });
    let result;
    try {
      const session = await PaynetSession.findOne({ referanceNo }).lean();
      result = await processPaynetNotification({
        session,
        referanceNo,
        isSucceed: parseIsSucceed(req),
        xactId: parseProviderXactIdFromSource(rawData),
        rawData,
      });
    } catch (error) {
      logger.error(
        { referanceNo, err: error?.message || String(error) },
        "paynet: return processing failed"
      );
      result = { ok: false, code: RESULT_CODES.PENDING };
    }
    logProcessingResult("return", referanceNo, result);
    if (result.code !== RESULT_CODES.PENDING) {
      return sendRedirect(res, redirectForResult(baseUrl, result, referanceNo));
    }
  }

  // Poll briefly: the server notification may arrive slightly after the browser.
  for (let attempt = 0; attempt < 4; attempt++) {
    const poll = await readSettledRedirect(baseUrl, referanceNo);
    if (poll.location) {
      logProcessingResult("return", referanceNo, {
        ok: Boolean(poll.session?.order),
        code: poll.session?.order ? RESULT_CODES.ALREADY_DONE : RESULT_CODES.MANUAL_REVIEW,
        orderId: poll.session?.order ? String(poll.session.order) : null,
        alreadyDone: true,
      });
      return sendRedirect(res, poll.location);
    }
    if (attempt < 3) {
      await new Promise((r) => setTimeout(r, 1200));
    }
  }

  // Not settled yet: the result page keeps checking the status.
  logProcessingResult("return", referanceNo, { ok: false, code: RESULT_CODES.PENDING });
  return sendRedirect(res, buildResultRedirectUrl(baseUrl, { status: "pending", ref: referanceNo }));
}

const PAYMENT_STATES = {
  pending: "pending",
  callback_received: "pending",
  success: "paid",
  manual_review: "review",
  resolved: "review",
  failed: "failed",
  expired: "failed",
};

/**
 * Public, read-only payment status for the result page. The random payment
 * reference is the only key; no personal data is returned.
 */
export async function getPaynetPaymentStatus(req, res) {
  const ref = String(req.query?.ref || "").trim();
  if (!ref || ref.length > 80) {
    return res.status(400).json({ message: "Geçersiz ödeme referansı." });
  }

  const session = await PaynetSession.findOne({ referanceNo: ref })
    .select("status order user")
    .lean();
  if (!session) return res.status(404).json({ state: "not_found" });

  const state = session.order ? "paid" : PAYMENT_STATES[session.status] || "pending";
  let order = null;
  if (session.order) {
    const doc = await Order.findById(session.order)
      .select(
        "orderNumber status payment.status items.name items.qty items.unitPrice items.pricing subtotal shipping shippingName total coupon.code pricing.couponDiscountAmount"
      )
      .lean();
    if (doc) {
      order = {
        orderNumber: doc.orderNumber,
        status: doc.status,
        paymentStatus: doc.payment?.status || null,
        items: (doc.items || []).map((item) => ({
          name: item.name,
          qty: item.qty,
          unitPrice: item.unitPrice,
          lineTotal: orderLineTotal(item),
        })),
        subtotal: Number(doc.subtotal || 0),
        couponCode: doc.coupon?.code || null,
        couponDiscount: Number(doc.pricing?.couponDiscountAmount || 0),
        shipping: doc.shipping,
        shippingName: doc.shippingName,
        total: doc.total,
      };
    }
  }

  res.setHeader?.("Cache-Control", "no-store");
  return res.json({ state, isGuest: !session.user, order });
}

/**
 * Admin-only config check: shows which URLs to set in the Paynet panel
 * and the last few PaynetSession records for debugging.
 */
export async function handlePaynetConfigCheck(req, res) {
  const config = assertPaynetConfigured();
  const { publicBaseUrl, sandbox, baseUrl } = config;
  const recentSessions = await PaynetSession.find()
    .sort({ createdAt: -1 })
    .limit(5)
    .select("referanceNo status callbackData callbackAt createdAt pricing.total lastError paymentUrl")
    .lean();

  return res.json({
    environment: {
      mode: sandbox ? "sandbox" : "live",
      baseUrl,
      publicBaseUrl,
      posType: config.posType,
      addCommissionToAmount: config.addCommissionToAmount,
      ratioCode: config.ratioCode || null,
      agentId: config.agentId || null,
      installments: config.installments || null,
      noInstallment: config.noInstallment,
      multiPayment: config.multiPayment,
    },
    panelSettings: {
      bildirim_url: `${publicBaseUrl}/api/payments/paynet/callback`,
      donus_url: `${publicBaseUrl}/api/payments/paynet/return`,
      note: "Bu iki URL'i Paynet panelindeki 'Bildirim URL' ve 'Dönüş URL' alanlarına girin.",
    },
    apiSends: {
      pos_type: config.posType,
      addcomission_to_amount: config.addCommissionToAmount,
      ratio_code: config.ratioCode || null,
      agent_id: config.agentId || null,
      installments: config.installments || null,
      no_instalment: config.noInstallment,
      multi_payment: config.multiPayment,
      confirmation_url: `${publicBaseUrl}/api/payments/paynet/callback`,
      return_url: `${publicBaseUrl}/api/payments/paynet/return`,
      succeed_url: `${publicBaseUrl}/api/payments/paynet/return?ref=<reference_no>&status=success`,
      error_url: `${publicBaseUrl}/api/payments/paynet/return?ref=<reference_no>&status=failed`,
    },
    recentSessions: recentSessions.map((s) => ({
      referanceNo: s.referanceNo,
      status: s.status,
      total: s.pricing?.total,
      createdAt: s.createdAt,
      callbackAt: s.callbackAt,
      callbackDataKeys: s.callbackData ? Object.keys(s.callbackData) : null,
      lastError: s.lastError,
      paymentUrlExists: Boolean(s.paymentUrl),
    })),
  });
}
