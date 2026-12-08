// CSV export of admin order lists, shaped for Excel in Turkish locale:
// UTF-8 with BOM (so Turkish letters show), ";" separator and decimal commas.
import { formatOrderStatus, formatPaymentStatus } from "../../utils/paymentReviewReasons.js";
import { formatPaymentMethodLabel } from "../../utils/paymentLabels.js";
import { formatVariantText } from "../../utils/colors.js";

export const CSV_BOM = "﻿";
const SEPARATOR = ";";
const LINE_END = "\r\n";
const SHOP_TIME_ZONE = "Europe/Istanbul";

export const ORDER_CSV_COLUMNS = [
  "Sipariş No",
  "Tarih",
  "Müşteri",
  "E-posta",
  "Telefon",
  "Şehir",
  "Ürünler",
  "Ara Toplam",
  "Kargo",
  "İndirim",
  "Toplam",
  "Durum",
  "Ödeme",
];

function round2(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

export function formatCsvAmount(value) {
  return round2(value).toFixed(2).replace(".", ",");
}

function formatCsvDate(value) {
  const date = value ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("tr-TR", {
    dateStyle: "short",
    timeStyle: "short",
    timeZone: SHOP_TIME_ZONE,
  }).format(date);
}

/** Quotes a cell when needed and neutralises spreadsheet formula injection. */
export function escapeCsvCell(value) {
  let text = value === undefined || value === null ? "" : String(value);
  // Amounts with a decimal comma ("123,45") stay bare so Excel reads numbers.
  if (/^-?\d+(,\d+)?$/.test(text)) return text;
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  // Commas and tabs are quoted too: a reader splitting on them must not turn
  // a fragment such as ",=HYPERLINK(...)" into its own formula cell.
  if (/[";,\t\r\n]/.test(text)) text = `"${text.replace(/"/g, '""')}"`;
  return text;
}

function itemLabel(item) {
  const variant = formatVariantText({
    color: item?.variant?.color,
    size: item?.variant?.size,
    attribute: item?.variant?.attribute,
  });
  const name = String(item?.name || "Ürün").trim();
  const qty = Math.max(1, Number(item?.qty || 1));
  return `${name}${variant ? ` (${variant})` : ""} x${qty}`;
}

/**
 * Amounts so that "Ara Toplam + Kargo - İndirim = Toplam": the pre-discount
 * subtotal when the order kept its pricing breakdown, otherwise the stored one.
 */
export function orderAmounts(order) {
  const subtotal = round2(order?.subtotal);
  const shipping = round2(order?.shipping);
  const total = round2(order?.total);
  const base = round2(order?.pricing?.baseSubtotal);
  const grossSubtotal = base > 0 ? Math.max(base, subtotal) : subtotal;
  const discount = Math.max(0, round2(grossSubtotal + shipping - total));
  return { subtotal: grossSubtotal, shipping, discount, total };
}

/**
 * Turkish numbers become "0532 123 45 67": no leading "+" (which the formula
 * guard would prefix with an apostrophe) and, thanks to the spaces, Excel
 * keeps it as text instead of dropping the leading zero.
 */
export function formatCsvPhone(value) {
  const raw = String(value ?? "").trim();
  const digits = raw.replace(/\D/g, "");
  let national = "";
  if (digits.length === 10 && digits.startsWith("5")) national = digits;
  else if (digits.length === 11 && digits.startsWith("05")) national = digits.slice(1);
  else if (digits.length === 12 && digits.startsWith("905")) national = digits.slice(2);
  if (!national) return raw;
  return `0${national.slice(0, 3)} ${national.slice(3, 6)} ${national.slice(6, 8)} ${national.slice(8)}`;
}

function customerOf(order) {
  const user = order?.user && typeof order.user === "object" ? order.user : null;
  const userName = [user?.firstName, user?.lastName].filter(Boolean).join(" ");
  return {
    name:
      String(order?.customer?.fullName || "").trim() ||
      userName ||
      String(order?.address?.fullName || "").trim(),
    email:
      String(order?.customer?.email || "").trim() ||
      String(user?.email || "").trim() ||
      String(order?.payment?.payer?.email || "").trim(),
    phone: formatCsvPhone(
      String(order?.customer?.phone || "").trim() ||
        String(order?.address?.phone || "").trim() ||
        String(user?.phone || "").trim()
    ),
  };
}

function paymentText(order) {
  const status = formatPaymentStatus(order?.payment?.status);
  const method = formatPaymentMethodLabel(order?.payment?.method, "");
  return [status !== "-" ? status : "", method && method !== "-" ? method : ""]
    .filter(Boolean)
    .join(" - ");
}

export function orderToCsvRow(order) {
  const customer = customerOf(order);
  const amounts = orderAmounts(order);
  return [
    order?.orderNumber || String(order?._id || ""),
    formatCsvDate(order?.createdAt),
    customer.name,
    customer.email,
    customer.phone,
    order?.address?.city || "",
    (order?.items || []).map(itemLabel).join(", "),
    formatCsvAmount(amounts.subtotal),
    formatCsvAmount(amounts.shipping),
    formatCsvAmount(amounts.discount),
    formatCsvAmount(amounts.total),
    formatOrderStatus(order?.status),
    paymentText(order),
  ];
}

export function buildOrdersCsv(orders = []) {
  const lines = [ORDER_CSV_COLUMNS, ...orders.map(orderToCsvRow)].map((row) =>
    row.map(escapeCsvCell).join(SEPARATOR)
  );
  return `${CSV_BOM}${lines.join(LINE_END)}${LINE_END}`;
}

export function buildOrdersCsvFilename(now = new Date()) {
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: SHOP_TIME_ZONE }).format(now);
  return `siparisler-${day}.csv`;
}
