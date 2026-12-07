/**
 * iletimerkezi.com SMS servisi
 *
 * Gerekli env değişkenleri:
 *   ILETIMERKEZI_KEY
 *   ILETIMERKEZI_HASH
 *   ILETIMERKEZI_SENDER
 *
 * Not:
 * 450 hatası devam ederse sorun büyük ihtimalle sender/headline tarafındadır.
 */

import { toTrMobileWithCountryCode } from "../../utils/phone.js";
import { logger } from "../utils/logger.js";

const API_URL = "https://api.iletimerkezi.com/v1/send-sms/json";

const KEY = (process.env.ILETIMERKEZI_KEY || "").trim();
const HASH = (process.env.ILETIMERKEZI_HASH || "").trim();
const SENDER = (process.env.ILETIMERKEZI_SENDER || "").trim();
const SUPPORT_PHONE = (process.env.SUPPORT_PHONE || "").trim();

/** "+905321234567" -> "***4567"; logs never carry a full phone number. */
export function maskPhone(phone) {
  const digits = String(phone || "").replace(/\D/g, "");
  if (!digits) return "";
  return `***${digits.slice(-4)}`;
}

function isEnabled() {
  return (process.env.SMS_SYSTEM || "").trim().toLowerCase() === "active";
}

function isConfigured() {
  return Boolean(KEY && HASH && SENDER);
}

function normalizeText(text) {
  return String(text || "")
    .replace(/\r\n/g, "\n")
    .trim();
}

async function parseJsonSafe(res) {
  try {
    return await res.json();
  } catch {
    return {};
  }
}

function extractStatus(data, httpStatus) {
  const code = Number(
    data?.response?.status?.code ?? data?.status?.code ?? httpStatus ?? -1,
  );

  const message =
    data?.response?.status?.message ??
    data?.status?.message ??
    `HTTP ${httpStatus}`;

  const orderId = String(data?.response?.order?.id ?? data?.order?.id ?? "");

  return { code, message, orderId };
}

/**
 * Tek bir numaraya SMS gönderir.
 * @param {string} phone
 * @param {string} text
 * @returns {Promise<{ ok: boolean, orderId?: string, error?: string, code?: number }>}
 */
export async function sendSms(phone, text) {
  if (!isEnabled()) {
    return { ok: false, error: "SMS sistemi devre dışı" };
  }

  if (!isConfigured()) {
    logger.warn("SMS: ILETIMERKEZI_KEY/HASH/SENDER tanımlanmamış, SMS atlanıyor");
    return { ok: false, error: "SMS yapılandırılmamış" };
  }

  const normalized = toTrMobileWithCountryCode(phone);
  if (!normalized) {
    logger.warn({ phone: maskPhone(phone) }, "SMS: geçersiz telefon numarası");
    return { ok: false, error: "Geçersiz telefon" };
  }

  const smsText = normalizeText(text);

  const body = {
    request: {
      authentication: {
        key: KEY,
        hash: HASH,
      },
      order: {
        sender: SENDER,
        iys: "0",
        message: {
          text: smsText,
          receipents: {
            number: [normalized],
          },
        },
      },
    },
  };

  try {
    const res = await fetch(API_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    });

    const data = await parseJsonSafe(res);
    const { code, message, orderId } = extractStatus(data, res.status);

    if (code === 200) {
      logger.info({ code, orderId, phone: maskPhone(normalized) }, "SMS gönderildi");
      return { ok: true, orderId, code };
    }

    logger.error(
      { code, message, phone: maskPhone(normalized), sender: SENDER },
      "SMS gönderilemedi"
    );

    return { ok: false, error: message, code };
  } catch (err) {
    logger.error(
      { phone: maskPhone(normalized), err: err?.message || String(err) },
      "SMS istek hatası"
    );
    return {
      ok: false,
      error: err?.message || "Bilinmeyen istek hatası",
    };
  }
}

/**
 * Sipariş alındı bildirimi
 */
export async function sendOrderReceivedSms(order) {
  const phone = order?.customer?.phone || order?.address?.phone;
  if (!phone) return { ok: false, error: "Telefon yok" };

  const orderNumber = order?.orderNumber || String(order?._id || "");
  const total = Number(order?.total ?? 0).toLocaleString("tr-TR", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

  const lines = [
    "Siparişiniz alındı.",
    `Sipariş No: #${orderNumber}`,
    `Toplam: ${total} TL`,
  ];

  if (SUPPORT_PHONE) {
    lines.push(`Destek: ${SUPPORT_PHONE}`);
  }

  return sendSms(phone, lines.join("\n"));
}

/**
 * Kargo barkodu ilk kez oluştuğunda gönderilir
 */
export async function sendOrderShippedSms(order) {
  const phone = order?.customer?.phone || order?.address?.phone;
  if (!phone) return { ok: false, error: "Telefon yok" };

  const orderNumber = order?.orderNumber || String(order?._id || "");
  const barcode = order?.tracking?.barcode || order?.tracking?.shipmentId || "";

  const lines = ["Siparişiniz kargoya verildi.", `Sipariş No: #${orderNumber}`];

  if (barcode) {
    lines.push(`MNG Kargo Takip No: ${barcode}`);
  }

  lines.push("MNG şubesi veya uygulamasından takip edebilirsiniz.");

  return sendSms(phone, lines.join("\n"));
}
