// Owner-side order tools: list/search, CSV export and invoice PDFs (admin
// upload + e-mail, admin view, customer download). Order creation and status
// changes stay in orderController.
import { promises as fs } from "fs";
import mongoose from "mongoose";
import Order from "../models/Order.js";
import User from "../models/User.js";
import { shapeOrder } from "./orderController.js";
import {
  findLatestPrintJobForOrder,
  getLatestPrintJobMap,
} from "../services/printJobService.js";
import {
  buildOrderInvoiceDownloadName,
  removeStoredOrderInvoicePdf,
  resolveOrderInvoicePdfPath,
  saveOrderInvoicePdf,
} from "../services/orderInvoicePdfService.js";
import {
  buildAdminOrderFilter,
  buildTextConditions,
  buildUserMatchFilter,
} from "../services/orderSearch.js";
import { buildOrdersCsv, buildOrdersCsvFilename } from "../services/orderCsvExport.js";
import { ensureColorNamesRegistered } from "../services/colorNameService.js";
import { sendInvoiceCustomerEmail } from "../services/mail/invoice.js";
import { logger } from "../utils/logger.js";

const USER_FIELDS = "firstName lastName email phone";
const MAX_MATCHED_USERS = 500;
export const MAX_EXPORT_ROWS = 5000;

function isObjectIdLike(value) {
  return mongoose.Types.ObjectId.isValid(String(value || ""));
}

async function findOrderByIdOrNumber(idOrNumber, extraFilter = {}) {
  const key = String(idOrNumber || "").trim();
  if (!key) return null;
  if (isObjectIdLike(key)) {
    const byId = await Order.findOne({ _id: key, ...extraFilter });
    if (byId) return byId;
  }
  return Order.findOne({ orderNumber: key, ...extraFilter });
}

/** Registered customers whose name/e-mail/phone matches the search text. */
async function findMatchedUserIds(q) {
  if (!buildTextConditions(q).length) return [];
  const userFilter = buildUserMatchFilter(q);
  if (!userFilter) return [];
  const users = await User.find(userFilter).select("_id").limit(MAX_MATCHED_USERS).lean();
  return users.map((user) => user._id);
}

export async function buildFilterFromQuery(query = {}) {
  const matchedUserIds = await findMatchedUserIds(query.q);
  return buildAdminOrderFilter(query, { matchedUserIds });
}

/**
 * Admin: GET /api/orders/admin
 * Query: q (order no / name / e-mail / phone), status, from, to (YYYY-MM-DD), user, page, limit
 */
export async function listAdminOrders(req, res) {
  try {
    const page = Math.max(1, Math.floor(Number(req.query.page || 1)) || 1);
    const limit = Math.min(100, Math.max(1, Math.floor(Number(req.query.limit || 20)) || 20));
    const skip = (page - 1) * limit;
    const filter = await buildFilterFromQuery(req.query || {});

    const [items, total] = await Promise.all([
      Order.find(filter)
        .sort({ createdAt: -1 })
        .populate("user", USER_FIELDS)
        .skip(skip)
        .limit(limit),
      Order.countDocuments(filter),
    ]);
    const printJobMap = await getLatestPrintJobMap(
      items.map((order) => order._id?.toString?.())
    );

    res.json({
      orders: items.map((order) =>
        shapeOrder(order, printJobMap.get(order._id?.toString?.()))
      ),
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit) || 1,
      },
    });
  } catch (error) {
    logger.error({ err: error?.message || String(error) }, "admin orders: list failed");
    res.status(500).json({ message: "Siparişler listelenemedi" });
  }
}

/** Admin: GET /api/orders/admin/export — same filters as the list, CSV for Excel. */
export async function exportAdminOrders(req, res) {
  try {
    const filter = await buildFilterFromQuery(req.query || {});
    const total = await Order.countDocuments(filter);
    if (total > MAX_EXPORT_ROWS) {
      return res.status(400).json({
        message: `Dışa aktarılacak ${total} sipariş var; en fazla ${MAX_EXPORT_ROWS} sipariş aktarılabilir. Lütfen tarih aralığını daraltın.`,
      });
    }

    const orders = await Order.find(filter)
      .sort({ createdAt: -1 })
      .populate("user", USER_FIELDS)
      .limit(MAX_EXPORT_ROWS)
      .lean();
    await ensureColorNamesRegistered();
    const csv = Buffer.from(buildOrdersCsv(orders), "utf8");
    const filename = buildOrdersCsvFilename();

    res
      .status(200)
      .setHeader("Content-Type", "text/csv; charset=utf-8")
      .setHeader("Content-Length", String(csv.length))
      .setHeader("Content-Disposition", `attachment; filename="${filename}"`)
      .setHeader("Cache-Control", "private, no-store")
      .send(csv);
  } catch (error) {
    logger.error({ err: error?.message || String(error) }, "admin orders: export failed");
    res.status(500).json({ message: "Siparişler dışa aktarılamadı" });
  }
}

/**
 * E-mails the invoice to the customer once per order. The order is claimed
 * atomically first so two uploads cannot both send; a failed send releases
 * the claim so the next upload tries again.
 * @returns {Promise<"sent"|"already_sent"|"no_recipient"|"failed">}
 */
export async function deliverInvoiceByEmail(order, pdf) {
  const storagePath = order?.invoicePdf?.storagePath;
  if (!storagePath) return "failed";
  const claimedAt = new Date();
  const claim = await Order.updateOne(
    {
      _id: order._id,
      "invoicePdf.storagePath": storagePath,
      "invoicePdf.emailedAt": null,
    },
    { $set: { "invoicePdf.emailedAt": claimedAt } }
  );
  if (!claim?.modifiedCount) return "already_sent";

  let result;
  try {
    result = await sendInvoiceCustomerEmail({
      order,
      pdf,
      filename: buildOrderInvoiceDownloadName(order),
    });
  } catch (error) {
    result = { ok: false, error: error?.message || String(error) };
  }

  if (result?.ok) {
    if (order.invoicePdf) order.invoicePdf.emailedAt = claimedAt;
    return "sent";
  }

  await Order.updateOne(
    { _id: order._id, "invoicePdf.emailedAt": claimedAt },
    { $set: { "invoicePdf.emailedAt": null } }
  ).catch(() => {});
  logger.warn(
    {
      orderNumber: order?.orderNumber,
      skipped: Boolean(result?.skipped),
      err: result?.error || "",
    },
    "invoice: customer e-mail not sent"
  );
  return result?.skipped ? "no_recipient" : "failed";
}

/**
 * Stores the new invoice file fields in one atomic update and returns the
 * previous invoicePdf (for file cleanup). emailedAt is never overwritten, so
 * two uploads at the same moment cannot undo the "already e-mailed" claim.
 */
export async function storeInvoicePdf(orderId, invoicePdf) {
  const uploadedBy = isObjectIdLike(invoicePdf.uploadedBy)
    ? new mongoose.Types.ObjectId(String(invoicePdf.uploadedBy))
    : null;
  const fields = {
    storagePath: String(invoicePdf.storagePath || ""),
    originalName: String(invoicePdf.originalName || ""),
    filename: String(invoicePdf.filename || "invoice.pdf"),
    mimeType: String(invoicePdf.mimeType || "application/pdf"),
    bytes: Number(invoicePdf.bytes || 0),
    uploadedAt: invoicePdf.uploadedAt || new Date(),
  };
  const previous = await Order.findOneAndUpdate(
    { _id: orderId },
    [
      {
        $set: {
          invoicePdf: {
            $mergeObjects: [
              { $literal: { emailedAt: null } },
              { $ifNull: ["$invoicePdf", {}] },
              { $literal: fields },
              { uploadedBy: { $literal: uploadedBy } },
            ],
          },
        },
      },
    ],
    { new: false, projection: { invoicePdf: 1 } }
  ).lean();
  return previous?.invoicePdf || null;
}

const INVOICE_EMAIL_MESSAGES = {
  sent: "Fatura PDF'i eklendi ve müşteriye e-postayla gönderildi.",
  already_sent: "Fatura PDF'i güncellendi. Fatura daha önce müşteriye e-postayla gönderildiği için tekrar gönderilmedi.",
  no_recipient: "Fatura PDF'i eklendi ancak e-posta gönderilemedi (müşteri e-postası yok veya e-posta ayarları eksik).",
  failed: "Fatura PDF'i eklendi ancak müşteriye e-posta gönderilemedi. Yeniden yükleyerek tekrar deneyebilirsiniz.",
};

/** Admin: POST /api/orders/admin/:id/invoice-pdf (form field "invoicePdf") */
export async function uploadOrderInvoicePdf(req, res) {
  try {
    if (!req.file?.buffer) {
      return res.status(400).json({ message: "PDF dosyası gerekli" });
    }

    const order = await findOrderByIdOrNumber(req.params.id);
    if (!order) return res.status(404).json({ message: "Sipariş bulunamadı" });

    const invoicePdf = await saveOrderInvoicePdf({
      order,
      file: req.file,
      uploadedBy: req.userId || null,
    });

    const previousInvoicePdf = await storeInvoicePdf(order._id, invoicePdf);
    order.invoicePdf = {
      ...invoicePdf,
      emailedAt: previousInvoicePdf?.emailedAt || null,
    };

    if (
      previousInvoicePdf?.storagePath &&
      previousInvoicePdf.storagePath !== invoicePdf.storagePath
    ) {
      await removeStoredOrderInvoicePdf(previousInvoicePdf).catch(() => {});
    }

    // The recipient falls back to the account e-mail, so populate first.
    await order.populate("user", USER_FIELDS);
    const emailStatus = await deliverInvoiceByEmail(order, req.file.buffer);

    const printJob = await findLatestPrintJobForOrder(order._id);
    res.status(201).json({
      order: shapeOrder(order, printJob),
      invoiceEmail: {
        status: emailStatus,
        message: INVOICE_EMAIL_MESSAGES[emailStatus],
      },
    });
  } catch (error) {
    const status = error?.status || 500;
    if (status >= 500) {
      logger.error({ err: error?.message || String(error) }, "invoice: upload failed");
    }
    res.status(status).json({
      message: status < 500 ? error.message : "Fatura PDF'i yüklenemedi",
    });
  }
}

async function sendInvoicePdf(res, order, disposition) {
  if (!order?.invoicePdf?.storagePath) {
    return res.status(404).json({ message: "Fatura PDF'i bulunamadı" });
  }
  const absolutePath = resolveOrderInvoicePdfPath(order.invoicePdf);
  const pdf = await fs.readFile(absolutePath);
  const filename = buildOrderInvoiceDownloadName(order);

  return res
    .status(200)
    .setHeader("Content-Type", "application/pdf")
    .setHeader("Content-Length", String(pdf.length))
    .setHeader(
      "Content-Disposition",
      `${disposition}; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`
    )
    .setHeader("Cache-Control", "private, no-store")
    .setHeader("X-Content-Type-Options", "nosniff")
    .send(pdf);
}

function handleInvoiceReadError(res, error) {
  if (error?.code === "ENOENT") {
    return res.status(404).json({ message: "Fatura PDF'i bulunamadı" });
  }
  logger.error({ err: error?.message || String(error) }, "invoice: read failed");
  return res.status(error?.status || 500).json({ message: "Fatura PDF'i açılamadı" });
}

/** Admin: GET /api/orders/admin/:id/invoice-pdf */
export async function openOrderInvoicePdf(req, res) {
  try {
    const order = await findOrderByIdOrNumber(req.params.id);
    if (!order) return res.status(404).json({ message: "Sipariş bulunamadı" });
    return await sendInvoicePdf(res, order, "inline");
  } catch (error) {
    return handleInvoiceReadError(res, error);
  }
}

/** Customer: GET /api/orders/:id/invoice-pdf — only the owner of the order. */
export async function downloadMyOrderInvoicePdf(req, res) {
  try {
    if (!req.userId) return res.status(401).json({ message: "Giriş yapmanız gerekiyor" });
    const order = await findOrderByIdOrNumber(req.params.id, { user: req.userId });
    if (!order) return res.status(404).json({ message: "Sipariş bulunamadı" });
    return await sendInvoicePdf(res, order, "attachment");
  } catch (error) {
    return handleInvoiceReadError(res, error);
  }
}
