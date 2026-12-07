/**
 * Small helpers shared by the order services: request errors, currency
 * rounding, variant keys and invoice defaults.
 */
import mongoose from "mongoose";

export const PAYMENT_CURRENCY = (process.env.PAYMENT_CURRENCY || "TRY").toUpperCase();
export const DEFAULT_INVOICE_IDENTITY_NUMBER = "11111111111";
export const DEFAULT_INVOICE_TYPE = "Bireysel";
export const DEFAULT_INVOICE_TAX_OFFICE = "\u00c7inili";

export function fail(status, message, extra = null) {
  const error = new Error(message);
  error.status = status;
  if (extra && Object.keys(extra || {}).length) {
    error.extra = extra;
    if (extra.code) error.code = extra.code;
  }
  throw error;
}

// normalize helpers
export function normalize(v) {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  return s ? s.toLowerCase() : null;
}

export function normalizeCode(code) {
  return String(code || "")
    .trim();
}

export function roundCurrency(value) {
  return Math.round(Number(value || 0) * 100) / 100;
}

export function sanitizeVariantValue(value) {
  if (value === undefined || value === null) return null;
  const trimmed = String(value).trim();
  return trimmed ? trimmed : null;
}

export function makeVariantKey(sel) {
  return [
    normalize(sel.color) || "",
    normalize(sel.size) || "",
    normalize(sel.attribute) || "",
  ].join("||");
}

export function variantKeyOf(row) {
  return [
    normalize(row?.color) || "",
    normalize(row?.size) || "",
    normalize(row?.attributeValue) || "",
  ].join("||");
}

export function decodeVariantKey(key) {
  const [color = "", size = "", attribute = ""] = String(key || "")
    .split("||")
    .map((part) => part || "");
  return {
    color: color || null,
    size: size || null,
    attribute: attribute || null,
  };
}

export function buildProductStockComboKey(variant = {}) {
  return `p|${normalize(variant.color) || ""}|${normalize(variant.size) || ""}|${
    normalize(variant.attribute) || ""
  }`;
}

export function isObjectIdLike(value) {
  return mongoose.Types.ObjectId.isValid(value);
}
