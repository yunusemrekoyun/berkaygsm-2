// Contact form message forwarded to the shop inbox.
import {
  buildEmailShell,
  escapeHtml,
  getMailConfig,
  sendEmail,
} from "../emailService.js";
import { BRAND_BORDER, BRAND_COLOR, BRAND_SURFACE } from "./brand.js";

export async function sendContactMessageAdminEmail({ message }) {
  const { adminInbox } = getMailConfig();
  if (!adminInbox || !message) return { ok: false, skipped: true };

  const bodyHtml = `
    <div style="margin-top:22px;padding:22px;border:1px solid ${BRAND_BORDER};border-radius:20px;background:#ffffff">
      <h2 style="margin:0 0 14px;font-size:18px;color:${BRAND_COLOR}">İletişim formu mesajı</h2>
      <div style="font-size:14px;line-height:1.8;color:#334155">
        <div><strong>Ad Soyad:</strong> ${escapeHtml(message.name || "-")}</div>
        <div><strong>E-posta:</strong> ${escapeHtml(message.email || "-")}</div>
        <div><strong>Telefon:</strong> ${escapeHtml(message.phone || "-")}</div>
        <div><strong>Konu:</strong> ${escapeHtml(message.subject || "-")}</div>
      </div>
      <div style="margin-top:16px;padding:16px;border-radius:16px;background:${BRAND_SURFACE};border:1px solid ${BRAND_BORDER};white-space:pre-wrap;color:#334155">
        ${escapeHtml(message.message || "")}
      </div>
    </div>
  `;

  const html = buildEmailShell({
    preheader: `${message.subject || "Konu yok"} başlıklı yeni iletişim formu mesajı.`,
    heading: "Yeni iletişim formu mesajı",
    intro: "Web sitesindeki iletişim formundan yeni bir mesaj alındı.",
    bodyHtml,
    footerNote:
      "Bu bildirim CepLife iletişim formu tarafından otomatik gönderilmiştir.",
  });

  const text = [
    "Yeni iletişim formu mesajı",
    `Ad Soyad: ${message.name || "-"}`,
    `E-posta: ${message.email || "-"}`,
    `Telefon: ${message.phone || "-"}`,
    `Konu: ${message.subject || "-"}`,
    "",
    `${message.message || ""}`,
  ].join("\n");

  return sendEmail({
    to: adminInbox,
    subject: `Yeni iletişim formu mesajı: ${message.subject || "Konu yok"}`,
    html,
    text,
    replyTo: message.email || undefined,
  });
}
