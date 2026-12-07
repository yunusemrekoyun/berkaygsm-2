// Customer e-mail carrying the invoice PDF the owner uploaded for an order.
// The PDF goes as an attachment: no link to the media host is ever sent.
import {
  buildEmailShell,
  escapeHtml,
  formatMoney,
  getPublicSiteUrl,
  sendEmail,
} from "../emailService.js";
import { OFFICIAL_SUPPORT_EMAIL } from "../../../config/siteContact.js";

const BOX_STYLE =
  "margin-top:22px;padding:22px;border:1px solid #bae6fd;border-radius:20px;background:#ffffff";
const ROW_STYLE = "font-size:14px;line-height:1.8;color:#334155";

export function getInvoiceRecipient(order, user = null) {
  const populated = order?.user && typeof order.user === "object" ? order.user : null;
  return String(
    order?.customer?.email ||
      user?.email ||
      populated?.email ||
      order?.payment?.payer?.email ||
      ""
  ).trim();
}

function recipientName(order, user = null) {
  const populated = order?.user && typeof order.user === "object" ? order.user : null;
  const source = user || populated;
  return String(
    order?.customer?.fullName ||
      order?.address?.fullName ||
      [source?.firstName, source?.lastName].filter(Boolean).join(" ") ||
      ""
  ).trim();
}

function formatDate(value) {
  const date = value ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) return "-";
  return new Intl.DateTimeFormat("tr-TR", {
    dateStyle: "medium",
    timeZone: "Europe/Istanbul",
  }).format(date);
}

/**
 * @param {object} params
 * @param {object} params.order
 * @param {Buffer} params.pdf
 * @param {string} params.filename
 * @param {object} [params.user]
 */
export function buildInvoiceEmail({ order, pdf, filename, user = null }) {
  const orderNumber = order?.orderNumber || "-";
  const name = recipientName(order, user);
  const greeting = name ? `Merhaba ${name},` : "Merhaba,";
  const isRegistered = Boolean(order?.user);
  const rows = [
    ["Sipariş no", orderNumber],
    ["Sipariş tarihi", formatDate(order?.createdAt)],
    ["Tutar", formatMoney(order?.total || 0)],
  ];
  const paragraphs = [
    `${orderNumber} numaralı siparişinizin faturası bu e-postanın ekindedir.`,
    isRegistered
      ? "Faturanıza dilediğiniz zaman hesabınızdaki Siparişler bölümünden de ulaşabilirsiniz."
      : "Lütfen bu e-postayı saklayın; faturanızın bir kopyası ektedir.",
    `Sorularınız için ${OFFICIAL_SUPPORT_EMAIL} adresinden bize yazabilirsiniz.`,
  ];

  const accountLink = isRegistered
    ? `<p style="margin:16px 0 0;${ROW_STYLE}"><a href="${escapeHtml(
        `${getPublicSiteUrl()}/account`
      )}">Hesabıma git</a></p>`
    : "";

  const bodyHtml = `
    <div style="${BOX_STYLE}">
      <div style="${ROW_STYLE}">${rows
        .map(([label, value]) => `<div><strong>${escapeHtml(label)}:</strong> ${escapeHtml(value)}</div>`)
        .join("")}</div>
      ${paragraphs.map((line) => `<p style="margin:16px 0 0;${ROW_STYLE}">${escapeHtml(line)}</p>`).join("")}
      ${accountLink}
    </div>
  `;

  const subject = `Faturanız: ${orderNumber}`;
  const html = buildEmailShell({
    preheader: `${orderNumber} numaralı siparişinizin faturası ektedir.`,
    heading: "Faturanız hazır",
    intro: greeting,
    bodyHtml,
  });
  const text = [
    greeting,
    ...paragraphs,
    ...rows.map(([label, value]) => `${label}: ${value}`),
  ].join("\n");

  return {
    subject,
    html,
    text,
    replyTo: OFFICIAL_SUPPORT_EMAIL,
    attachments: [
      {
        filename: filename || `${orderNumber}-fatura.pdf`,
        content: pdf,
        contentType: "application/pdf",
      },
    ],
  };
}

export async function sendInvoiceCustomerEmail({ order, pdf, filename, user = null }) {
  const to = getInvoiceRecipient(order, user);
  if (!to || !order || !pdf) return { ok: false, skipped: true };
  return sendEmail({ to, ...buildInvoiceEmail({ order, pdf, filename, user }) });
}
