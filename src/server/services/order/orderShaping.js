/**
 * Turns order documents into API payloads: the full admin view, the customer
 * view and the masked public tracking view.
 */
import { shapePrintJob } from "../printJobService.js";
import {
  DEFAULT_INVOICE_IDENTITY_NUMBER,
  DEFAULT_INVOICE_TAX_OFFICE,
  DEFAULT_INVOICE_TYPE,
} from "./orderCommon.js";

function hasTrackingInfo(tracking = null) {
  if (!tracking || typeof tracking !== "object") return false;
  return [
    tracking.provider,
    tracking.barcode,
    tracking.trackingUrl,
    tracking.shipmentId,
    tracking.referenceId,
    tracking.statusLabel,
    tracking.estimatedDeliveryDate,
    tracking.shippedAt,
    tracking.deliveredAt,
    tracking.lastSyncedAt,
  ].some(Boolean) || tracking.statusCode !== undefined && tracking.statusCode !== null;
}

export function shapeOrder(doc, printJob = null) {
  if (!doc) return null;
  const rawUser = doc.user;
  const populatedUser =
    rawUser && typeof rawUser === "object" && "_id" in rawUser ? rawUser : null;
  const userId = populatedUser
    ? populatedUser._id.toString()
    : rawUser?.toString?.() || rawUser;
  const customerSnapshot =
    doc.customer && typeof doc.customer === "object" ? doc.customer : null;
  const customerFullName =
    String(customerSnapshot?.fullName || "").trim() ||
    [populatedUser?.firstName, populatedUser?.lastName].filter(Boolean).join(" ") ||
    String(doc.address?.fullName || "").trim();
  const customerEmail =
    String(customerSnapshot?.email || "").trim() ||
    String(populatedUser?.email || "").trim() ||
    String(doc.payment?.payer?.email || "").trim();
  const customerPhone =
    String(customerSnapshot?.phone || "").trim() ||
    String(doc.address?.phone || "").trim() ||
    String(populatedUser?.phone || "").trim();
  return {
    id: doc._id.toString(),
    orderNumber: doc.orderNumber || doc._id.toString(),
    user: populatedUser
      ? {
          id: userId,
          firstName: populatedUser.firstName || "",
          lastName: populatedUser.lastName || "",
          email: populatedUser.email || "",
          phone: populatedUser.phone || "",
        }
      : userId,
    customer: {
      fullName: customerFullName,
      email: customerEmail,
      phone: customerPhone,
      isGuest: customerSnapshot?.isGuest === true || !userId,
    },
    invoice: doc.invoice
      ? {
          identityNumber:
            doc.invoice.identityNumber || DEFAULT_INVOICE_IDENTITY_NUMBER,
          type: doc.invoice.type || DEFAULT_INVOICE_TYPE,
          taxOffice: doc.invoice.taxOffice || DEFAULT_INVOICE_TAX_OFFICE,
        }
      : {
          identityNumber: DEFAULT_INVOICE_IDENTITY_NUMBER,
          type: DEFAULT_INVOICE_TYPE,
          taxOffice: DEFAULT_INVOICE_TAX_OFFICE,
        },
    invoicePdf: doc.invoicePdf?.storagePath
      ? {
          uploaded: true,
          originalName: doc.invoicePdf.originalName || "invoice.pdf",
          filename: doc.invoicePdf.filename || "invoice.pdf",
          mimeType: doc.invoicePdf.mimeType || "application/pdf",
          bytes: Number(doc.invoicePdf.bytes || 0),
          uploadedAt: doc.invoicePdf.uploadedAt || null,
          uploadedBy:
            doc.invoicePdf.uploadedBy?.toString?.() ||
            doc.invoicePdf.uploadedBy ||
            null,
        }
      : {
          uploaded: false,
          originalName: "",
          filename: "",
          mimeType: "",
          bytes: 0,
          uploadedAt: null,
          uploadedBy: null,
        },
    items: doc.items.map((i) => ({
      kind: i.kind,
      ref: i.ref?.toString?.() || i.ref,
      name: i.name,
      unitPrice: i.unitPrice,
      originalUnitPrice: i.originalUnitPrice ?? i.unitPrice,
      qty: i.qty,
      image: i.image || "",
      pricing: i.pricing
        ? {
            baseUnitPrice: i.pricing.baseUnitPrice ?? i.originalUnitPrice ?? i.unitPrice,
            standard: i.pricing.standard
              ? {
                  discountId:
                    i.pricing.standard.discountId?.toString?.() ||
                    i.pricing.standard.discountId ||
                    null,
                  name: i.pricing.standard.name || "",
                  percentage: i.pricing.standard.percentage || 0,
                  amount: i.pricing.standard.amount || 0,
                  removedBy: i.pricing.standard.removedBy || null,
                }
              : null,
            stacked: i.pricing.stacked
              ? {
                  stackedDiscountId:
                    i.pricing.stacked.stackedDiscountId?.toString?.() ||
                    i.pricing.stacked.stackedDiscountId ||
                    null,
                  percentage: i.pricing.stacked.percentage || 0,
                  quantity: i.pricing.stacked.quantity || 0,
                  amount: i.pricing.stacked.amount || 0,
                  disabledByCoupon: i.pricing.stacked.disabledByCoupon === true,
                }
              : null,
            coupon: i.pricing.coupon
              ? {
                  code: i.pricing.coupon.code || null,
                  percentage: i.pricing.coupon.percentage || 0,
                  amount: i.pricing.coupon.amount || 0,
                }
              : null,
          }
        : null,
      variant: i.variant
        ? {
            color: i.variant.color || null,
            size: i.variant.size || null,
            attribute: i.variant.attribute || null,
          }
        : null,
      selections:
        Array.isArray(i.selections) && i.selections.length
          ? i.selections.map((s) => ({
              productId: s.productId?.toString?.() || s.productId,
              color: s.color || null,
              size: s.size || null,
              attribute: s.attribute || null,
              qtyInSet: s.qtyInSet || 1,
            }))
          : [],
    })),
    address: doc.address,
    note: doc.note || "",
    subtotal: doc.subtotal,
    shipping: doc.shipping,
    shippingName: doc.shippingName || "Standart Kargo",
    total: doc.total,
    coupon: doc.coupon?.code
      ? {
          couponId: doc.coupon.couponId?.toString?.() || null,
          assignmentId: doc.coupon.assignmentId?.toString?.() || null,
          code: doc.coupon.code,
          template: doc.coupon.template || null,
          audience: doc.coupon.audience || null,
          percentage: doc.coupon.percentage,
          eligibleSubtotal: doc.coupon.eligibleSubtotal || 0,
          discountAmount: doc.coupon.discountAmount,
          minSubtotal: doc.coupon.minSubtotal,
        }
      : null,
    pricing: doc.pricing
      ? {
          baseSubtotal: doc.pricing.baseSubtotal || 0,
          standardDiscountAmount: doc.pricing.standardDiscountAmount || 0,
          stackedDiscountAmount: doc.pricing.stackedDiscountAmount || 0,
          couponDiscountAmount: doc.pricing.couponDiscountAmount || 0,
          stacked: doc.pricing.stacked
            ? {
                stackedDiscountId:
                  doc.pricing.stacked.stackedDiscountId?.toString?.() ||
                  doc.pricing.stacked.stackedDiscountId ||
                  null,
                quantity: doc.pricing.stacked.quantity || 0,
                eligibleQuantity: doc.pricing.stacked.eligibleQuantity || 0,
                percentage: doc.pricing.stacked.percentage || 0,
                eligibleSubtotal: doc.pricing.stacked.eligibleSubtotal || 0,
                discountAmount: doc.pricing.stacked.discountAmount || 0,
                allowCouponStacking:
                  doc.pricing.stacked.allowCouponStacking !== false,
                allowDiscountStacking:
                  doc.pricing.stacked.allowDiscountStacking !== false,
                disabledByCoupon:
                  doc.pricing.stacked.disabledByCoupon === true,
              }
            : null,
        }
      : null,
    status: doc.status,
    payment: doc.payment,
    tracking: hasTrackingInfo(doc.tracking)
      ? {
          provider: doc.tracking.provider || "mng",
          barcode: doc.tracking.barcode || null,
          trackingUrl: doc.tracking.trackingUrl || null,
          shipmentId: doc.tracking.shipmentId || null,
          referenceId: doc.tracking.referenceId || null,
          statusCode: doc.tracking.statusCode ?? null,
          statusLabel: doc.tracking.statusLabel || null,
          estimatedDeliveryDate: doc.tracking.estimatedDeliveryDate || null,
          shippedAt: doc.tracking.shippedAt || null,
          deliveredAt: doc.tracking.deliveredAt || null,
          lastSyncedAt: doc.tracking.lastSyncedAt || null,
        }
      : null,
    // Admin only (removed in shapeCustomerOrder): MNG creation state.
    shipment: doc.shipment?.status
      ? {
          status: doc.shipment.status,
          provider: doc.shipment.provider || "mng",
          manual: doc.shipment.manual === true,
          referenceId: doc.shipment.referenceId || null,
          shipmentId: doc.shipment.shipmentId || null,
          lastError: doc.shipment.lastError || "",
          attempts: Number(doc.shipment.attempts || 0),
          createdAt: doc.shipment.createdAt || null,
          updatedAt: doc.shipment.updatedAt || null,
        }
      : null,
    printJob: shapePrintJob(printJob || doc.printJob || null),
    // Which contract version the buyer accepted (never the IP).
    legalConsent: doc.legalConsent?.version
      ? {
          version: doc.legalConsent.version,
          acceptedAt: doc.legalConsent.acceptedAt || null,
        }
      : null,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

export function shapeCustomerOrder(doc) {
  const shaped = shapeOrder(doc, null);
  if (!shaped) return shaped;
  delete shaped.printJob;
  delete shaped.shipment;
  // Customers only learn whether an invoice exists; they download it via
  // GET /api/orders/:id/invoice-pdf (orderAdminController).
  shaped.invoicePdf = { uploaded: shaped.invoicePdf?.uploaded === true };
  return shaped;
}

// --- Public (kimlik doğrulamasız) response için maskeleme yardımcıları ---

function maskEmail(email) {
  const raw = String(email || "").trim();
  if (!raw) return "";
  const atIdx = raw.indexOf("@");
  if (atIdx < 0) return `${raw.slice(0, 2)}***`;
  const local = raw.slice(0, atIdx);
  const domain = raw.slice(atIdx);
  const visible = local.slice(0, Math.min(2, local.length));
  return `${visible}***${domain}`;
}

function maskPhone(phone) {
  const raw = String(phone || "").trim();
  if (!raw) return "";
  if (raw.length <= 5) return "***";
  return `${raw.slice(0, 3)}****${raw.slice(-2)}`;
}

export function normalizeLookupEmail(email) {
  return String(email || "").trim().toLowerCase();
}

export function normalizePublicOrderNumber(value) {
  return String(value || "").trim().toUpperCase();
}

export function matchesPublicTrackingEmail(order, email) {
  const lookupEmail = normalizeLookupEmail(email);
  if (!lookupEmail) return false;

  const userEmail =
    order?.user && typeof order.user === "object" ? order.user.email : null;

  return [
    order?.customer?.email,
    order?.payment?.payer?.email,
    userEmail,
  ].some((candidate) => normalizeLookupEmail(candidate) === lookupEmail);
}

/**
 * Kimlik doğrulaması olmadan halka açık sipariş takibinde kullanılan şekillendirici.
 * Tam adres satırı, telefon ve email maskeli döner; admin ve kullanıcı görünümleri etkilenmez.
 */
export function shapePublicOrder(doc) {
  const shaped = shapeCustomerOrder(doc);
  if (!shaped) return shaped;

  // Fatura yalnızca giriş yapmış sipariş sahibine indirilir; misafirlere e-posta ile gider.
  delete shaped.invoicePdf;
  // Sözleşme ve ön bilgilendirme formu maskeli verilerle oluşturulamaz;
  // misafir alıcı maskesiz hallerini sipariş e-postasının ekinde alır.
  delete shaped.legalConsent;

  if (shaped.customer) {
    const cust = shaped.customer?.toObject?.() ?? shaped.customer;
    shaped.customer = {
      ...cust,
      email: maskEmail(cust.email),
      phone: maskPhone(cust.phone),
    };
  }

  if (shaped.address) {
    const addr = shaped.address?.toObject?.() ?? shaped.address;
    shaped.address = {
      ...addr,
      phone: maskPhone(addr.phone),
      // Tam adres satırı public response'da gizlenir; şehir/ilçe yeterlidir.
      addressLine: addr.addressLine ? "***" : "",
    };
  }

  if (shaped.invoice) {
    const inv = shaped.invoice?.toObject?.() ?? shaped.invoice;
    shaped.invoice = {
      ...inv,
      identityNumber: "***",
    };
  }

  return shaped;
}
