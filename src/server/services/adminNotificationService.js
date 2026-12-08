import mongoose from "mongoose";
import Product from "../models/Product.js";
import AdminNotification from "../models/AdminNotification.js";
import { logger } from "../utils/logger.js";
import { formatPaymentReviewReason } from "../../utils/paymentReviewReasons.js";
import { formatColorLabel } from "../../utils/colors.js";
import { ensureColorNamesRegistered } from "./colorNameService.js";

const DEFAULT_LOW_STOCK_THRESHOLD = 3;

/** Stock level at or below which a low-stock notification is raised (env LOW_STOCK_THRESHOLD, default 3). */
export function getLowStockThreshold() {
  const raw = String(process.env.LOW_STOCK_THRESHOLD ?? "").trim();
  if (!raw) return DEFAULT_LOW_STOCK_THRESHOLD;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0) return DEFAULT_LOW_STOCK_THRESHOLD;
  return parsed;
}

function applySession(query, session) {
  if (session) query.session(session);
  return query;
}

function asNumber(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function cleanText(value) {
  if (value === undefined || value === null) return "";
  return String(value).trim();
}

function buildVariantLabel({ color, size, attributeValue }) {
  return [formatColorLabel(cleanText(color)), cleanText(size), cleanText(attributeValue)]
    .filter(Boolean)
    .join(" / ");
}

async function resolveProductSnapshot({
  owner,
  productName,
  productSlug,
  image,
  session,
}) {
  const snapshot = {
    productName: cleanText(productName),
    productSlug: cleanText(productSlug),
    image: cleanText(image),
  };
  if (snapshot.productName && snapshot.productSlug) return snapshot;
  if (!mongoose.Types.ObjectId.isValid(String(owner || ""))) return snapshot;

  const query = Product.findById(owner).select("name slug images");
  const product = await applySession(query, session).lean();
  if (!product) return snapshot;

  return {
    productName: snapshot.productName || cleanText(product.name) || "Ürün",
    productSlug: snapshot.productSlug || cleanText(product.slug),
    image:
      snapshot.image ||
      cleanText(product?.images?.[0]?.url || product?.mainImage || ""),
  };
}

export async function maybeCreateLowStockNotification({
  ownerModel,
  owner,
  stockItemId = null,
  comboKey = "",
  color = null,
  size = null,
  attributeValue = null,
  previousQty,
  qtyOnHand,
  productName = "",
  productSlug = "",
  image = "",
  threshold = getLowStockThreshold(),
  session = null,
}) {
  const previous = asNumber(previousQty, NaN);
  const next = Math.max(0, asNumber(qtyOnHand, 0));

  if (ownerModel !== "Product") return null;
  if (!Number.isFinite(previous) || previous <= threshold || next > threshold) {
    return null;
  }

  const ownerId = String(owner || "").trim();
  if (!mongoose.Types.ObjectId.isValid(ownerId)) return null;

  const normalizedComboKey = cleanText(comboKey);
  const existingQuery = AdminNotification.findOne({
    type: "low_stock",
    ownerModel: "Product",
    owner: ownerId,
    comboKey: normalizedComboKey,
    readAt: null,
  });
  const existing = await applySession(existingQuery, session).lean();
  if (existing) return existing;

  const snapshot = await resolveProductSnapshot({
    owner: ownerId,
    productName,
    productSlug,
    image,
    session,
  });
  await ensureColorNamesRegistered();
  const variantLabel = buildVariantLabel({ color, size, attributeValue });
  const productLabel = snapshot.productName || "Ürün";
  const title = "Düşük stok uyarısı";
  const message = variantLabel
    ? `${productLabel} (${variantLabel}) stoğu ${next} adede düştü.`
    : `${productLabel} stoğu ${next} adede düştü.`;

  const payload = {
    type: "low_stock",
    ownerModel: "Product",
    owner: ownerId,
    stockItem:
      stockItemId && mongoose.Types.ObjectId.isValid(String(stockItemId))
        ? stockItemId
        : null,
    comboKey: normalizedComboKey,
    title,
    message,
    data: {
      productName: snapshot.productName || productLabel,
      productSlug: snapshot.productSlug || "",
      image: snapshot.image || "",
      color: cleanText(color) || null,
      size: cleanText(size) || null,
      attributeValue: cleanText(attributeValue) || null,
      variantLabel,
      previousQty: previous,
      qtyOnHand: next,
      threshold,
    },
  };

  if (session) {
    return (await AdminNotification.create([payload], { session }))[0];
  }
  return AdminNotification.create(payload);
}

export async function createPendingReviewNotification({
  targetType = "product",
  owner,
  targetName = "",
  targetSlug = "",
  reviewId = "",
  reviewerName = "",
  reviewerEmail = "",
  rating = 0,
  title = "",
  body = "",
  session = null,
}) {
  const normalizedTargetType = cleanText(targetType).toLowerCase() === "set" ? "set" : "product";
  const ownerModel = normalizedTargetType === "set" ? "Set" : "Product";
  const ownerId = String(owner || "").trim();
  if (!mongoose.Types.ObjectId.isValid(ownerId)) return null;

  const safeTargetName = cleanText(targetName) || (normalizedTargetType === "set" ? "Set" : "Ürün");
  const safeReviewerName = cleanText(reviewerName) || cleanText(reviewerEmail) || "Müşteri";
  const safeRating = Math.max(0, Math.min(5, asNumber(rating, 0)));
  const message = `${safeReviewerName}, “${safeTargetName}” için ${safeRating || "?"}/5 puanlı yeni bir yorum gönderdi.`;
  const payload = {
    type: "review_pending",
    ownerModel,
    owner: ownerId,
    title: "Onay bekleyen yeni yorum",
    message,
    data: {
      targetType: normalizedTargetType,
      targetName: safeTargetName,
      targetSlug: cleanText(targetSlug),
      reviewId: cleanText(reviewId),
      reviewerName: safeReviewerName,
      reviewerEmail: cleanText(reviewerEmail),
      rating: safeRating,
      reviewTitle: cleanText(title),
      reviewBody: cleanText(body),
    },
  };

  if (session) {
    return (await AdminNotification.create([payload], { session }))[0];
  }
  return AdminNotification.create(payload);
}

// ─── operational notifications (orders, payments, cargo, contact form) ──────

function idString(value) {
  const raw = value?._id ?? value;
  return raw === undefined || raw === null ? "" : String(raw);
}

function validObjectIdOrNull(value) {
  const id = idString(value);
  return mongoose.Types.ObjectId.isValid(id) ? id : null;
}

function formatTry(value) {
  const amount = asNumber(value, 0);
  return `${amount.toLocaleString("tr-TR", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} TL`;
}

function orderCustomerName(order) {
  return (
    cleanText(order?.customer?.fullName) ||
    cleanText(order?.address?.fullName) ||
    [order?.user?.firstName, order?.user?.lastName].map(cleanText).filter(Boolean).join(" ") ||
    "Müşteri"
  );
}

function truncate(value, max) {
  const text = cleanText(value);
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/**
 * Builders turn a domain object into a notification document. `dedupeKey`
 * keeps retries (payment notification retries, repeated cargo failures) from
 * piling up; `dedupeUnreadOnly` allows a new notice once the old one was read;
 * `refreshExisting` updates the text of the unread notice (latest error) in one
 * atomic upsert instead of keeping the first one.
 */
const NOTIFICATION_BUILDERS = {
  new_order({ order }) {
    const orderId = validObjectIdOrNull(order);
    if (!orderId) return null;
    const orderNumber = cleanText(order?.orderNumber) || orderId;
    const customerName = orderCustomerName(order);
    return {
      ownerModel: "Order",
      owner: orderId,
      dedupeKey: `order:${orderId}`,
      title: "Yeni sipariş",
      message: `${customerName}, ${formatTry(order?.total)} tutarında ${orderNumber} numaralı siparişi verdi.`,
      data: {
        orderId,
        orderNumber,
        customerName,
        amount: asNumber(order?.total, 0),
      },
    };
  },

  payment_review({ session, paidAmount = null }) {
    const sessionId = validObjectIdOrNull(session);
    if (!sessionId) return null;
    const referenceNo = cleanText(session?.referanceNo);
    const reason = formatPaymentReviewReason(session?.lastError?.code);
    const customerName =
      cleanText(session?.customer?.fullName) ||
      cleanText(session?.addressSnapshot?.fullName) ||
      "Müşteri";
    const amount = asNumber(paidAmount ?? session?.verification?.paidAmount ?? session?.pricing?.total, 0);
    return {
      ownerModel: "PaynetSession",
      owner: sessionId,
      dedupeKey: `payment-session:${sessionId}`,
      title: "Ödeme kontrol bekliyor",
      message: `${customerName} ödemesi otomatik siparişe çevrilmedi: ${reason}.`,
      data: {
        customerName,
        amount,
        reason,
        referenceNo,
      },
    };
  },

  shipment_failed({ order, error = "" }) {
    const orderId = validObjectIdOrNull(order);
    if (!orderId) return null;
    const orderNumber = cleanText(order?.orderNumber) || orderId;
    const reason = truncate(error?.message || error, 300) || "Bilinmeyen hata";
    return {
      ownerModel: "Order",
      owner: orderId,
      dedupeKey: `shipment:${orderId}`,
      dedupeUnreadOnly: true,
      refreshExisting: true,
      title: "Kargo kaydı oluşturulamadı",
      message: `${orderNumber} numaralı sipariş için MNG kargo kaydı oluşturulamadı: ${reason}`,
      data: {
        orderId,
        orderNumber,
        customerName: orderCustomerName(order),
        reason,
      },
    };
  },

  contact_message({ message }) {
    const messageId = validObjectIdOrNull(message);
    if (!messageId) return null;
    const senderName = cleanText(message?.name) || cleanText(message?.email) || "Ziyaretçi";
    const subject = truncate(message?.subject, 160);
    return {
      ownerModel: "ContactMessage",
      owner: messageId,
      dedupeKey: `contact:${messageId}`,
      title: "Yeni iletişim mesajı",
      message: subject ? `${senderName}: ${subject}` : `${senderName} iletişim formundan mesaj gönderdi.`,
      data: {
        messageId,
        senderName,
        senderEmail: cleanText(message?.email),
        subject,
      },
    };
  },
};

export const OPERATIONAL_NOTIFICATION_TYPES = Object.freeze(Object.keys(NOTIFICATION_BUILDERS));

export function buildAdminNotification(type, payload = {}) {
  const builder = NOTIFICATION_BUILDERS[type];
  if (!builder) return null;
  const built = builder(payload || {});
  return built ? { type, ...built } : null;
}

/**
 * Creates an owner notification for an operational event. Never throws: it is
 * called after commits (order created, payment parked, contact form saved) and
 * a notification problem must not affect the caller.
 *
 * @param {"new_order"|"payment_review"|"shipment_failed"|"contact_message"} type
 * @param {object} payload - { order } | { session, paidAmount } | { order, error } | { message }
 * @returns {Promise<object|null>} the stored (or already existing) notification
 */
export async function createAdminNotification(type, payload = {}) {
  try {
    const built = buildAdminNotification(type, payload);
    if (!built) {
      if (!NOTIFICATION_BUILDERS[type]) {
        logger.warn({ type }, "admin notification: unknown type");
      }
      return null;
    }

    const { dedupeKey, dedupeUnreadOnly, refreshExisting, ...doc } = built;
    if (refreshExisting) {
      // type, comboKey and readAt come from the filter on insert.
      const { type: _type, title, message, data, ...insertOnly } = doc;
      return await AdminNotification.findOneAndUpdate(
        { type, comboKey: dedupeKey, readAt: null },
        { $set: { title, message, data }, $setOnInsert: insertOnly },
        { upsert: true, new: true, setDefaultsOnInsert: true }
      );
    }

    const existing = await AdminNotification.findOne({
      type,
      comboKey: dedupeKey,
      ...(dedupeUnreadOnly ? { readAt: null } : {}),
    }).lean();
    if (existing) return existing;

    return await AdminNotification.create({ ...doc, comboKey: dedupeKey });
  } catch (error) {
    logger.error(
      { type, err: error?.message || String(error) },
      "admin notification: create failed"
    );
    return null;
  }
}
