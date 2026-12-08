// Owner e-mails for the payment flow: a payment parked for manual review and
// a paid order that needs attention (stock shortfall, possible duplicate).
import {
  buildEmailShell,
  escapeHtml,
  formatMoney,
  getPublicSiteUrl,
  sendEmail,
} from "../emailService.js";
import { OFFICIAL_SUPPORT_EMAIL } from "../../../config/siteContact.js";
import { formatPaymentReviewReason } from "../../../utils/paymentReviewReasons.js";

const BOX_STYLE =
  "margin-top:22px;padding:22px;border:1px solid #bae6fd;border-radius:20px;background:#ffffff";
const ROW_STYLE = "font-size:14px;line-height:1.8;color:#334155";

export function getAdminInbox() {
  return String(process.env.MAIL_ADMIN_INBOX || OFFICIAL_SUPPORT_EMAIL || "").trim();
}

function formatDate(value) {
  const date = value ? new Date(value) : new Date();
  if (Number.isNaN(date.getTime())) return "-";
  return new Intl.DateTimeFormat("tr-TR", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Europe/Istanbul",
  }).format(date);
}

function variantText(entry) {
  return [entry?.color, entry?.size, entry?.attribute].filter(Boolean).join(" / ");
}

function renderRows(rows) {
  return rows
    .map(([label, value]) => `<div><strong>${escapeHtml(label)}:</strong> ${escapeHtml(value || "-")}</div>`)
    .join("");
}

function adminLink(path) {
  return `${getPublicSiteUrl()}${path}`;
}

export function buildPaymentReviewEmail({ session, paidAmount = null }) {
  const reasonCode = session?.lastError?.code || "MANUAL_REVIEW";
  const reason = formatPaymentReviewReason(reasonCode);
  const customer = session?.customer || {};
  const rows = [
    ["Sebep", reason],
    ["Referans", session?.referanceNo || "-"],
    ["Paynet işlem no", session?.providerXactId || "-"],
    ["Beklenen tutar", session?.orphan ? "-" : formatMoney(session?.pricing?.total || 0)],
    ["Ödenen tutar", paidAmount != null ? formatMoney(paidAmount) : "-"],
    ["Müşteri", customer.fullName || session?.addressSnapshot?.fullName || "-"],
    ["E-posta", customer.email || "-"],
    ["Telefon", customer.phone || session?.addressSnapshot?.phone || "-"],
    ["Zaman", formatDate(session?.callbackAt || session?.updatedAt || session?.createdAt)],
  ];
  const detail = String(session?.lastError?.message || "").trim();

  const bodyHtml = `
    <div style="${BOX_STYLE}">
      <div style="${ROW_STYLE}">${renderRows(rows)}</div>
      ${detail ? `<p style="margin:16px 0 0;${ROW_STYLE}">${escapeHtml(detail)}</p>` : ""}
      <p style="margin:16px 0 0;${ROW_STYLE}">
        Yönetim panelindeki <a href="${escapeHtml(adminLink("/admin/payment-review"))}">Ödeme İnceleme</a>
        ekranından siparişe çevirebilir veya iade ettikten sonra çözüldü olarak işaretleyebilirsiniz.
      </p>
    </div>
  `;

  const subject = `Ödeme kontrol bekliyor: ${session?.referanceNo || "-"}`;
  const html = buildEmailShell({
    preheader: `${reason} (${session?.referanceNo || "-"})`,
    heading: "Ödeme kontrol bekliyor",
    intro: "Bu ödeme otomatik olarak siparişe çevrilmedi. Lütfen kontrol edin.",
    bodyHtml,
    badgeLabel: "CepLife Ödeme Bildirimi",
  });
  const text = [
    "Ödeme kontrol bekliyor",
    ...rows.map(([label, value]) => `${label}: ${value || "-"}`),
    detail,
    `Ödeme İnceleme: ${adminLink("/admin/payment-review")}`,
  ]
    .filter(Boolean)
    .join("\n");

  return { subject, html, text, replyTo: customer.email || undefined };
}

export async function sendPaymentReviewAdminEmail({ session, paidAmount = null }) {
  const to = getAdminInbox();
  if (!to || !session) return { ok: false, skipped: true };
  const mail = buildPaymentReviewEmail({ session, paidAmount });
  return sendEmail({ to, ...mail });
}

export function buildOrderAttentionEmail({ order }) {
  const flags = order?.flags || {};
  const shortfall = Array.isArray(flags.stockShortfall) ? flags.stockShortfall : [];
  const duplicates = Array.isArray(flags.duplicateOrderNumbers) ? flags.duplicateOrderNumbers : [];
  const customer = order?.customer || {};
  const notes = [];
  if (shortfall.length) {
    notes.push("Sipariş ödendi ancak bazı ürünler stokta yok. Tedarik edin ya da müşteriyle görüşüp iade edin.");
  }
  if (flags.possibleDuplicatePayment) {
    notes.push(
      `Aynı müşteri son 24 saatte aynı ürünler için başka bir ödeme daha yaptı (${duplicates.join(", ") || "-"}). Mükerrer ödeme olabilir.`
    );
  }
  if (flags.couponNotConsumed) {
    notes.push(
      `Kupon ${flags.couponNotConsumed} limiti dolduğu için tüketilemedi; indirim yine de uygulandı.`
    );
  }

  const rows = [
    ["Sipariş", order?.orderNumber || "-"],
    ["Tutar", formatMoney(order?.total || 0)],
    ["Müşteri", customer.fullName || "-"],
    ["E-posta", customer.email || "-"],
    ["Telefon", customer.phone || "-"],
  ];
  const shortfallLines = shortfall.map((entry) => {
    const variant = variantText(entry);
    return `${entry?.productName || "Ürün"}${variant ? ` (${variant})` : ""}: ${entry?.missing || 0} adet eksik`;
  });

  const bodyHtml = `
    <div style="${BOX_STYLE}">
      <div style="${ROW_STYLE}">${renderRows(rows)}</div>
      ${notes.map((note) => `<p style="margin:16px 0 0;${ROW_STYLE}">${escapeHtml(note)}</p>`).join("")}
      ${
        shortfallLines.length
          ? `<ul style="margin:12px 0 0;padding-left:18px;${ROW_STYLE}">${shortfallLines
              .map((line) => `<li>${escapeHtml(line)}</li>`)
              .join("")}</ul>`
          : ""
      }
    </div>
  `;

  const subject = `Siparişi kontrol edin: ${order?.orderNumber || "-"}`;
  const html = buildEmailShell({
    preheader: notes[0] || "Sipariş kontrol bekliyor",
    heading: "Siparişi kontrol edin",
    intro: "Ödemesi alınan bu sipariş otomatik oluşturuldu, ancak bakmanız gereken bir durum var.",
    bodyHtml,
    badgeLabel: "CepLife Sipariş Bildirimi",
  });
  const text = [
    "Siparişi kontrol edin",
    ...rows.map(([label, value]) => `${label}: ${value || "-"}`),
    ...notes,
    ...shortfallLines.map((line) => `- ${line}`),
  ].join("\n");

  return { subject, html, text, replyTo: customer.email || undefined };
}

export async function sendOrderAttentionAdminEmail({ order }) {
  const to = getAdminInbox();
  if (!to || !order) return { ok: false, skipped: true };
  return sendEmail({ to, ...buildOrderAttentionEmail({ order }) });
}

/**
 * Customer e-mail after the owner closed a parked payment without an order
 * (usually after a refund). The result page promised the customer an e-mail.
 */
export function buildPaymentResolvedCustomerEmail({ session }) {
  const customer = session?.customer || {};
  const name = String(customer.fullName || session?.addressSnapshot?.fullName || "").trim();
  const greeting = name ? `Merhaba ${name},` : "Merhaba,";
  const amount = session?.verification?.paidAmount ?? session?.pricing?.total ?? null;
  const rows = [
    ["Ödeme referansı", session?.referanceNo || "-"],
    ["Tutar", amount != null ? formatMoney(amount) : "-"],
  ];
  const paragraphs = [
    "Kontrol ettiğimiz ödemenizle ilgili inceleme tamamlandı. Bu ödeme için sipariş oluşturulmadı.",
    "Kartınızdan çekilen bir tutar varsa iadesi yapılmıştır; tutarın kartınıza yansıması bankanıza bağlı olarak birkaç iş günü sürebilir.",
    `Sorularınız için ${OFFICIAL_SUPPORT_EMAIL} adresinden bize yazabilirsiniz.`,
  ];

  const bodyHtml = `
    <div style="${BOX_STYLE}">
      <div style="${ROW_STYLE}">${renderRows(rows)}</div>
      ${paragraphs.map((line) => `<p style="margin:16px 0 0;${ROW_STYLE}">${escapeHtml(line)}</p>`).join("")}
    </div>
  `;

  const heading = "Ödemenizin incelemesi tamamlandı";
  const html = buildEmailShell({
    preheader: "Ödemenizle ilgili inceleme tamamlandı.",
    heading,
    intro: greeting,
    bodyHtml,
    badgeLabel: "CepLife Ödeme Bildirimi",
  });
  const text = [greeting, ...paragraphs, ...rows.map(([label, value]) => `${label}: ${value || "-"}`)].join("\n");

  return { subject: heading, html, text, replyTo: OFFICIAL_SUPPORT_EMAIL };
}

export async function sendPaymentResolvedCustomerEmail({ session }) {
  const to = String(session?.customer?.email || "").trim();
  if (!to || !session || session.orphan) return { ok: false, skipped: true };
  return sendEmail({ to, ...buildPaymentResolvedCustomerEmail({ session }) });
}
