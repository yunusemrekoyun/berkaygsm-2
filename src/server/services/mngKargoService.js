/**
 * MNG Kargo (DHL eCommerce Turkey) REST API entegrasyonu
 *
 * Env değişkenleri:
 *   MNG_API_BASE_URL      - https://testapi.mngkargo.com.tr/mngapi/api  (sandbox)
 *                           https://apizone.mngkargo.com.tr/mngapi/api  (canlı)
 *   MNG_CLIENT_ID         - IBM API Connect x-ibm-client-id
 *   MNG_CLIENT_SECRET     - IBM API Connect x-ibm-client-secret
 *   MNG_CUSTOMER_NUMBER   - MNG müşteri numarası
 *   MNG_PASSWORD          - MNG API şifresi
 *   MNG_DEFAULT_DESI      - Varsayılan desi (ör. 1)
 *   MNG_DEFAULT_KG        - Varsayılan kg  (ör. 0.5)
 */

import { normalizeTrMobile, normalizeTrPhoneLocal } from "../../utils/phone.js";
import { logger } from "../utils/logger.js";
import { notifyAlert } from "./alertService.js";

export const MNG_TEST_BASE_URL = "https://testapi.mngkargo.com.tr/mngapi/api";
const REQUEST_TIMEOUT_MS = 15_000;
const MAX_ERROR_TEXT = 300;

export class MngConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = "MngConfigError";
  }
}

/** A non-OK MNG response; `status` is the HTTP status code. */
export class MngHttpError extends Error {
  constructor(message, status) {
    super(message);
    this.name = "MngHttpError";
    this.status = status;
  }
}

/** True for 401/403: the API client is not allowed to use that endpoint. */
export function isMngAccessDenied(error) {
  return error instanceof MngHttpError && (error.status === 401 || error.status === 403);
}

/**
 * MNG settings from the environment. Outside production a missing base URL
 * falls back to the MNG test API; in production it is a configuration error,
 * so real orders are never silently sent to the sandbox.
 */
export function getMngConfig(env = process.env) {
  const explicitBaseUrl = String(env.MNG_API_BASE_URL || "").trim().replace(/\/+$/, "");
  const isProduction = String(env.NODE_ENV || "").trim() === "production";
  const clientId = String(env.MNG_CLIENT_ID || "").trim();
  const clientSecret = String(env.MNG_CLIENT_SECRET || "").trim();
  const customerNumber = String(env.MNG_CUSTOMER_NUMBER || "").trim();
  const password = String(env.MNG_PASSWORD || "").trim();

  let error = "";
  if (!clientId || !clientSecret || !customerNumber || !password) {
    error = "MNG Kargo API bilgileri eksik (MNG_CLIENT_ID, MNG_CLIENT_SECRET, MNG_CUSTOMER_NUMBER, MNG_PASSWORD).";
  } else if (!explicitBaseUrl && isProduction) {
    error = "MNG_API_BASE_URL tanımlı değil; canlı ortamda MNG test API'si kullanılmaz.";
  }

  return {
    baseUrl: explicitBaseUrl || MNG_TEST_BASE_URL,
    clientId,
    clientSecret,
    customerNumber,
    password,
    defaultDesi: Number(env.MNG_DEFAULT_DESI || 1),
    defaultKg: Number(env.MNG_DEFAULT_KG || 0.5),
    trackingUrlTemplate: String(env.MNG_TRACKING_URL_TEMPLATE || "").trim(),
    configured: !error,
    error,
  };
}

function requireConfig(env = process.env) {
  const config = getMngConfig(env);
  if (!config.configured) {
    logger.error({ reason: config.error }, "mng: not configured");
    void notifyAlert({
      level: "error",
      title: "MNG Kargo yapılandırması eksik",
      details: config.error,
      dedupeKey: "mng:config",
      dedupeWindowMs: 6 * 60 * 60 * 1000,
    });
    throw new MngConfigError(config.error);
  }
  return config;
}

export function isMngConfigured(env = process.env) {
  return getMngConfig(env).configured;
}

// Short, single-line error text: MNG error bodies can be long HTML pages.
export function summarizeErrorText(text) {
  return String(text || "")
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_ERROR_TEXT);
}

// --- Token önbelleği ---
let _cachedToken = null;
let _cachedTokenKey = "";
let _tokenExpiresAt = 0;

export function resetMngTokenCache() {
  _cachedToken = null;
  _cachedTokenKey = "";
  _tokenExpiresAt = 0;
}

async function fetchToken(config) {
  const res = await fetch(`${config.baseUrl}/token`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-ibm-client-id": config.clientId,
      "x-ibm-client-secret": config.clientSecret,
    },
    body: JSON.stringify({
      customerNumber: config.customerNumber,
      password: config.password,
      identityType: 1,
    }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`MNG token alınamadı (${res.status}): ${summarizeErrorText(text)}`);
  }

  const data = await res.json();
  const token = data.jwt || data.token || data.access_token || data.Token;
  if (!token) throw new Error("MNG token yanıtı geçersiz: token alanı yok");

  // MNG "jwtExpireDate" döndürür; ayrıştırmak yerine sürenin %80'inde yenile.
  const expiresIn = Number(data.expiresIn || data.expires_in || 3600);
  _cachedToken = token;
  _cachedTokenKey = `${config.baseUrl}|${config.clientId}|${config.customerNumber}`;
  _tokenExpiresAt = Date.now() + expiresIn * 1000 * 0.8;
  return token;
}

async function getToken(config) {
  const key = `${config.baseUrl}|${config.clientId}|${config.customerNumber}`;
  if (_cachedToken && _cachedTokenKey === key && Date.now() < _tokenExpiresAt) {
    return _cachedToken;
  }
  return fetchToken(config);
}

function ibmHeaders(config, token) {
  return {
    "Content-Type": "application/json",
    Authorization: `Bearer ${token}`,
    "x-ibm-client-id": config.clientId,
    "x-ibm-client-secret": config.clientSecret,
  };
}

/**
 * Public tracking link for a barcode: MNG's own URL when it sent one,
 * otherwise MNG_TRACKING_URL_TEMPLATE with {barcode} replaced, otherwise null.
 */
export function buildTrackingUrl({ barcode, trackingUrl } = {}, env = process.env) {
  if (trackingUrl) return trackingUrl;
  const template = getMngConfig(env).trackingUrlTemplate;
  if (!barcode || !template || !template.includes("{barcode}")) return null;
  return template.replace("{barcode}", encodeURIComponent(barcode));
}

function normalizeString(value) {
  const normalized = String(value ?? "").trim();
  return normalized || null;
}

function asObjectList(payload) {
  if (Array.isArray(payload)) {
    return payload.filter((item) => item && typeof item === "object");
  }
  if (payload && typeof payload === "object") {
    return [payload];
  }
  return [];
}

function firstDefined(...values) {
  for (const value of values) {
    if (value === undefined || value === null) continue;
    if (typeof value === "string" && !value.trim()) continue;
    return value;
  }
  return null;
}

export function parseCreateOrderResponse(payload, fallbackReferenceId = "") {
  const [entry = null] = asObjectList(payload);
  const referenceId = normalizeString(
    firstDefined(entry?.referenceId, fallbackReferenceId)
  );
  const shipmentId = normalizeString(
    firstDefined(
      entry?.orderInvoiceId,
      entry?.orderInvoiceDetailId,
      entry?.shipmentId,
      entry?.shipmentNumber
    )
  );

  return {
    shipmentId,
    referenceId,
    orderInvoiceId: normalizeString(entry?.orderInvoiceId),
    orderInvoiceDetailId: normalizeString(entry?.orderInvoiceDetailId),
    shipperBranchCode: normalizeString(entry?.shipperBranchCode),
    raw: entry,
  };
}

export function normalizeShipmentRecord(payload, fallbackReferenceId = "") {
  const [entry = null] = asObjectList(payload);
  const shipment = entry?.shipment && typeof entry.shipment === "object"
    ? entry.shipment
    : null;
  const referenceId = normalizeString(
    firstDefined(entry?.referenceId, shipment?.referenceId, fallbackReferenceId)
  );
  // We send our order number as the order barcode; only a different value is
  // MNG's own tracking number.
  const barcodeCandidates = [entry?.barcode, shipment?.barcode, shipment?.shipmentNumber]
    .map(normalizeString)
    .filter(
      (value) => value && (!referenceId || value.toUpperCase() !== referenceId.toUpperCase())
    );

  return {
    raw: entry,
    shipment: shipment || null,
    referenceId,
    shipmentId: normalizeString(
      firstDefined(
        entry?.shipmentId,
        entry?.orderInvoiceId,
        entry?.orderInvoiceDetailId,
        shipment?.shipmentId,
        shipment?.shipmentNumber
      )
    ),
    barcode: barcodeCandidates[0] || null,
    trackingUrl: normalizeString(
      firstDefined(entry?.trackingUrl, shipment?.trackingUrl)
    ),
    statusCode: firstDefined(
      entry?.shipmentStatusCode,
      entry?.statusCode,
      shipment?.shipmentStatusCode,
      shipment?.statusCode
    ),
    estimatedDeliveryDate: normalizeString(
      firstDefined(
        entry?.estimatedDeliveryDate,
        shipment?.estimatedDeliveryDate,
        shipment?.deliveryDate
      )
    ),
    isDelivered: [entry?.isDelivered, shipment?.isDelivered].some(
      (value) => value === true || value === 1 || value === "1" || value === "true"
    ),
  };
}

// --- Kargo Kaydı Oluşturma ---

/**
 * MNG alıcı telefonu: 10 haneli yerel biçim ("5XXXXXXXXX").
 * Önce cep numarası aranır (varış SMS'i için), yoksa geçerli sabit hat kabul edilir.
 * Hiçbiri çözümlenemezse boş string döner (rastgele kesilmiş numara gönderilmez).
 */
export function resolveRecipientPhone(order) {
  const candidates = [order?.address?.phone, order?.customer?.phone];
  for (const candidate of candidates) {
    const mobile = normalizeTrMobile(candidate);
    if (mobile) return mobile;
  }
  for (const candidate of candidates) {
    const local = normalizeTrPhoneLocal(candidate);
    if (local) return local;
  }
  return "";
}

/**
 * Siparişi MNG sistemine kargo olarak kaydeder.
 * @param {object} order  - Mongoose Order belgesi (address, customer, orderNumber alanları dolu olmalı)
 * @returns {{ barcode, trackingUrl, shipmentId, referenceId, estimatedDeliveryDate }}
 */
export async function createShipment(order, { env = process.env } = {}) {
  const config = requireConfig(env);
  const token = await getToken(config);

  const phone = resolveRecipientPhone(order);

  // Spec: barcode must be same as referenceId, uppercase
  const referenceId = String(order.orderNumber || "").toUpperCase();
  // Piece barcode: parça bazlı ayrı barkod
  const pieceBarcode = `${referenceId}-P1`;
  // desi ve kg integer olmalı (spec: int32), minimum 1
  const desi = Math.max(1, Math.ceil(config.defaultDesi || 1));
  const kg = Math.max(1, Math.ceil(config.defaultKg || 1));

  const body = {
    order: {
      referenceId,
      barcode: referenceId,           // spec: "Barcode must be same with ReferenceId"
      shipmentServiceType: 1,         // 1: STANDART_TESLİMAT
      packagingType: 3,               // 3: PAKET
      content: "Ürün",
      description: referenceId,
      paymentType: 1,                 // 1: GONDERICI_ODER (gönderici öder)
      deliveryType: 1,                // 1: ADRESE_TESLIM
      smsPreference1: 1,              // varış şubesine ulaşınca alıcıya SMS
      smsPreference2: 0,
      smsPreference3: 0,
      isCOD: 0,
      codAmount: 0,
      marketPlaceShortCode: "",
      marketPlaceSaleCode: "",
      pudoId: "",
    },
    orderPieceList: [
      {
        barcode: pieceBarcode,
        desi,                          // int32
        kg,                            // int32 (field adı "kg", "weight" değil)
        content: "Ürün",
      },
    ],
    recipient: {
      fullName: order.address?.fullName || order.customer?.fullName || "",
      address: order.address?.addressLine || "",
      cityCode: 0,                    // CBS Info API'den alınabilir, 0 ile cityName kabul edilir
      districtCode: 0,
      cityName: order.address?.city || "",
      districtName: order.address?.district || "",
      mobilePhoneNumber: phone,
      email: order.customer?.email || "",
    },
  };

  const res = await fetch(`${config.baseUrl}/standardcmdapi/createOrder`, {
    method: "POST",
    headers: ibmHeaders(config, token),
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`MNG kargo oluşturulamadı (${res.status}): ${summarizeErrorText(text)}`);
  }

  const data = await res.json();
  const parsed = parseCreateOrderResponse(data, referenceId);

  // Only ids are logged; the raw response is never written to the log.
  logger.info(
    {
      orderNumber: order.orderNumber,
      referenceId: parsed.referenceId,
      shipmentId: parsed.shipmentId,
      orderInvoiceId: parsed.orderInvoiceId,
      orderInvoiceDetailId: parsed.orderInvoiceDetailId,
      shipperBranchCode: parsed.shipperBranchCode,
    },
    "mng: shipment created"
  );

  if (!parsed.shipmentId) {
    logger.warn(
      {
        orderNumber: order.orderNumber,
        referenceId,
        responseType: Array.isArray(data) ? "array" : typeof data,
        responseLength: Array.isArray(data) ? data.length : undefined,
      },
      "mng: createOrder response has no shipment id"
    );
  }

  return {
    barcode: null,
    trackingUrl: null,
    shipmentId: parsed.shipmentId,
    referenceId: parsed.referenceId || referenceId,
    estimatedDeliveryDate: null,
  };
}

// --- Durum Senkronizasyonu (Cron) ---

/** MNG kargo durum kodları */
export const MNG_STATUS = {
  1: "Gönderi Hazırlandı",
  2: "Transfer Aşamasında",
  3: "Teslimat Birimine Ulaştı",
  4: "Alıcı Adresine Yönlendirildi",
  5: "Teslim Edildi",
  6: "Teslim Edilemedi",
  7: "Geri Geliyor",
  8: "Destek Gerekiyor",
};

export const MNG_DELIVERED_STATUS = 5;

/**
 * Current state of one shipment, by our reference (the order number).
 * Returns the raw MNG record, or null when MNG does not know the reference yet.
 * Throws on configuration, auth and server errors.
 */
export async function fetchShipmentStatus(referenceId, { env = process.env } = {}) {
  const config = requireConfig(env);
  const token = await getToken(config);
  const ref = encodeURIComponent(String(referenceId || "").toUpperCase());

  const res = await fetch(`${config.baseUrl}/standardqueryapi/getshipmentstatus/${ref}`, {
    headers: ibmHeaders(config, token),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (res.status === 404) return null;
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new MngHttpError(
      `MNG durum sorgusu başarısız (${res.status}): ${summarizeErrorText(text)}`,
      res.status
    );
  }

  const data = await res.json().catch(() => null);
  const [entry = null] = asObjectList(data);
  return entry;
}

// MNG works in Turkish time (UTC+3 all year).
const TR_OFFSET_MS = 3 * 60 * 60 * 1000;

function trParts(date) {
  const d = new Date(date.getTime() + TR_OFFSET_MS);
  const pad = (n) => String(n).padStart(2, "0");
  const day = `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`;
  return {
    day,
    dateTime: `${day}${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`,
  };
}

/** Start of the Turkish calendar day after `date`. */
function nextTrDayStart(date) {
  const shifted = new Date(date.getTime() + TR_OFFSET_MS);
  const startOfDay = Date.UTC(
    shifted.getUTCFullYear(),
    shifted.getUTCMonth(),
    shifted.getUTCDate() + 1
  );
  return new Date(startOfDay - TR_OFFSET_MS);
}

/**
 * The (statusDate, statusDateTime) windows for the bulk "status changed"
 * query covering `since` up to `until`: one per Turkish calendar day, the
 * first starting at `since`, the others at midnight.
 */
export function statusChangedWindows(since, until = new Date()) {
  const windows = [];
  let cursor = new Date(since);
  const end = new Date(until);
  while (cursor <= end && windows.length < 60) {
    const { day, dateTime } = trParts(cursor);
    windows.push({ statusDate: day, statusDateTime: dateTime });
    cursor = nextTrDayStart(cursor);
  }
  return windows;
}

/**
 * Shipments whose status changed on `statusDate` since `statusDateTime`
 * (bulk query API). Used as a fallback when the client may not use the
 * per-shipment status query. Returns raw MNG records.
 */
export async function fetchStatusChangedShipments(
  { statusDate, statusDateTime },
  { env = process.env } = {}
) {
  const config = requireConfig(env);
  const token = await getToken(config);
  const url = `${config.baseUrl}/bulkqueryapi/getStatusChangedShipments/${statusDate}/${statusDateTime}`;
  const res = await fetch(url, {
    headers: ibmHeaders(config, token),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  // 404: nothing changed in that window.
  if (res.status === 404) return [];
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new MngHttpError(
      `MNG toplu durum sorgusu başarısız (${res.status}): ${summarizeErrorText(text)}`,
      res.status
    );
  }
  const data = await res.json().catch(() => null);
  return asObjectList(data);
}
