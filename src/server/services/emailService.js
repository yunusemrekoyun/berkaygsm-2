import nodemailer from "nodemailer";
import {
  OFFICIAL_ADDRESS,
  OFFICIAL_PHONE,
  OFFICIAL_SUPPORT_EMAIL,
} from "../../config/siteContact.js";
import { logger } from "../utils/logger.js";
import { BRAND_BORDER, BRAND_COLOR, BRAND_SURFACE } from "./mail/brand.js";

// Mail transport, configuration and the shared HTML shell. The templates
// live in ./mail/<feature>.js; the order, contact and maintenance senders are
// re-exported below so existing imports of this module keep working.
export { sendContactMessageAdminEmail } from "./mail/contact.js";
export { sendMaintenanceAnnouncementEmail } from "./mail/maintenanceAnnouncement.js";
export { sendOrderAdminEmail, sendOrderCustomerEmail } from "./mail/orderReceived.js";
export { sendOrderShippedEmail } from "./mail/orderShipped.js";

let cachedTransporter = null;

const LOGO_PATH = "/ceplife-logo-cropped.png";

function env(name, fallback = "") {
  return String(process.env[name] || fallback || "").trim();
}

export function escapeHtml(value) {
  return String(value || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function formatMoney(value) {
  return new Intl.NumberFormat("tr-TR", {
    style: "currency",
    currency: "TRY",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number(value || 0));
}

export function formatDate(value) {
  const date = value ? new Date(value) : new Date();
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("tr-TR", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Europe/Istanbul",
  }).format(date);
}

export function getMailConfig() {
  const fromAddress = env("MAIL_FROM_ADDRESS", OFFICIAL_SUPPORT_EMAIL);
  const adminInbox = env("MAIL_ADMIN_INBOX", OFFICIAL_SUPPORT_EMAIL);
  const fromName = env("MAIL_FROM_NAME", "CepLife");
  const appPassword = env("MAIL_APP_PASSWORD");

  return {
    fromAddress,
    adminInbox,
    fromName,
    appPassword,
  };
}

export function getPublicSiteUrl() {
  const explicit =
    env("MAIL_PUBLIC_BASE_URL") ||
    env("NEXT_PUBLIC_SITE_URL") ||
    env("NEXT_PUBLIC_APP_URL");
  if (explicit) return explicit.replace(/\/+$/, "");

  const expectedHostname = env("TURNSTILE_EXPECTED_HOSTNAME", "ceplife.com");
  if (!expectedHostname) return "https://ceplife.com";
  return `https://${expectedHostname}`.replace(/\/+$/, "");
}

function getLogoUrl() {
  return `${getPublicSiteUrl()}${LOGO_PATH}`;
}


export function buildEmailShell({
  preheader = "",
  heading,
  intro,
  bodyHtml,
  footerNote = "",
  badgeLabel = "CepLife Sipariş Bildirimi",
}) {
  const logoUrl = getLogoUrl();
  return `
    <!doctype html>
    <html lang="tr">
      <body style="margin:0;padding:0;background:#eef7ff;font-family:Arial,Helvetica,sans-serif;color:#0f172a">
        <div style="display:none;max-height:0;overflow:hidden;opacity:0">${escapeHtml(
          preheader
        )}</div>
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#eef7ff;padding:28px 12px">
          <tr>
            <td align="center">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:680px;background:#ffffff;border:1px solid ${BRAND_BORDER};border-radius:24px;overflow:hidden;box-shadow:0 20px 50px rgba(12,74,110,0.12)">
                <tr>
                  <td style="padding:28px 28px 20px;background:linear-gradient(180deg,#f5fbff 0%,#ffffff 100%)">
                    <div style="text-align:center">
                      <img src="${escapeHtml(
                        logoUrl
                      )}" alt="CepLife" width="180" style="margin:0 auto 18px;display:block;height:auto;max-width:180px" />
                      <div style="display:inline-block;padding:7px 14px;border-radius:999px;background:${BRAND_SURFACE};border:1px solid ${BRAND_BORDER};font-size:11px;letter-spacing:0.12em;text-transform:uppercase;color:${BRAND_COLOR};font-weight:700">
                        ${escapeHtml(badgeLabel)}
                      </div>
                      <h1 style="margin:18px 0 8px;font-size:28px;line-height:1.2;color:${BRAND_COLOR}">
                        ${escapeHtml(heading)}
                      </h1>
                      <p style="margin:0 auto;max-width:540px;font-size:15px;line-height:1.7;color:#475569">
                        ${escapeHtml(intro)}
                      </p>
                    </div>
                  </td>
                </tr>
                <tr>
                  <td style="padding:0 28px 28px">
                    ${bodyHtml}
                    <div style="margin-top:28px;padding-top:18px;border-top:1px solid #e0f2fe;font-size:12px;line-height:1.8;color:#64748b">
                      ${footerNote || ""}
                      <div>${escapeHtml(OFFICIAL_SUPPORT_EMAIL)} · ${escapeHtml(
                        OFFICIAL_PHONE
                      )}</div>
                      <div>${escapeHtml(OFFICIAL_ADDRESS)}</div>
                    </div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
        </table>
      </body>
    </html>
  `;
}

export function isMailConfigured() {
  const config = getMailConfig();
  return Boolean(config.fromAddress && config.appPassword);
}

function getTransporter() {
  if (cachedTransporter) return cachedTransporter;

  const { fromAddress, appPassword } = getMailConfig();
  if (!fromAddress || !appPassword) return null;

  cachedTransporter = nodemailer.createTransport({
    service: "gmail",
    auth: {
      user: fromAddress,
      pass: appPassword,
    },
  });

  return cachedTransporter;
}

// Failed sends since the process started. The failure itself cannot be
// reported by e-mail (the same SMTP account is broken), so it is logged with
// the stable message "Mail send failed" that the host monitor (ops/monitor)
// watches in the container logs.
const mailFailureState =
  globalThis.__ceplifeMailFailureState ||
  (globalThis.__ceplifeMailFailureState = { count: 0 });

// Shared by the per-feature mail modules (src/server/services/mail/*).
// Optional: cc, and attachments in nodemailer format
// ([{ filename, content, contentType }]).
export async function sendEmail({ to, cc, subject, html, text, replyTo, attachments }) {
  const transporter = getTransporter();
  const { fromAddress, fromName } = getMailConfig();

  if (!transporter) {
    logger.warn("Mail transporter not configured; skipping e-mail send");
    return { ok: false, skipped: true };
  }

  try {
    const info = await transporter.sendMail({
      from: `"${fromName}" <${fromAddress}>`,
      to,
      ...(cc ? { cc } : {}),
      subject,
      html,
      text,
      replyTo: replyTo || undefined,
      ...(Array.isArray(attachments) && attachments.length ? { attachments } : {}),
    });

    return { ok: true, messageId: info?.messageId || "" };
  } catch (error) {
    mailFailureState.count += 1;
    logger.error(
      {
        event: "mail.send_failed",
        err: error?.message || String(error),
        to,
        subject,
        failuresSinceStart: mailFailureState.count,
      },
      "Mail send failed"
    );
    return { ok: false, error: error?.message || "mail-send-failed" };
  }
}
