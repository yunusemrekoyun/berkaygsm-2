// Maintenance mode on/off announcement sent to opted-in customers, with a
// signed one-click unsubscribe link.
import {
  OFFICIAL_PHONE,
  OFFICIAL_SUPPORT_EMAIL,
} from "../../../config/siteContact.js";
import { signMaintenanceAnnouncementUnsubscribeToken } from "../../utils/maintenanceAnnouncementTokens.js";
import {
  buildEmailShell,
  escapeHtml,
  getPublicSiteUrl,
  sendEmail,
} from "../emailService.js";
import { BRAND_BORDER, BRAND_COLOR } from "./brand.js";

function getMaintenanceAnnouncementUnsubscribeUrl(user) {
  const token = signMaintenanceAnnouncementUnsubscribeToken({
    userId: user?._id || user?.id,
    email: user?.email,
  });
  return `${getPublicSiteUrl()}/api/maintenance-announcements/unsubscribe?token=${encodeURIComponent(
    token
  )}`;
}

export async function sendMaintenanceAnnouncementEmail({ user, enabled }) {
  const email = String(user?.email || "").trim().toLowerCase();
  if (!email) return { ok: false, skipped: true };

  const fullName =
    `${user?.firstName || ""} ${user?.lastName || ""}`.trim() ||
    "CepLife müşterisi";
  const unsubscribeUrl = getMaintenanceAnnouncementUnsubscribeUrl(user);
  const subject = enabled
    ? "CepLife geçici olarak bakım modunda"
    : "CepLife yeniden yayında";
  const heading = enabled ? "Sitemiz bakımda" : "Sitemiz yeniden açıldı";
  const intro = enabled
    ? "Altyapımız üzerinde kısa süreli bir bakım çalışması yürütüyoruz. En kısa sürede yeniden hizmet vermeye devam edeceğiz."
    : "Bakım çalışmamız tamamlandı. CepLife yeniden yayında ve sipariş almaya devam ediyor.";
  const bodyHtml = `
    <div style="margin-top:22px;padding:24px;border:1px solid ${BRAND_BORDER};border-radius:20px;background:#ffffff">
      <div style="font-size:16px;line-height:1.8;color:#334155">
        Merhaba ${escapeHtml(fullName)},
      </div>
      <div style="margin-top:12px;font-size:15px;line-height:1.8;color:#475569">
        ${
          enabled
            ? "CepLife mağazamız geçici olarak bakım moduna alınmıştır. Bu süreçte mağaza arayüzü kapalı olacaktır."
            : "CepLife mağazamız tekrar erişime açılmıştır. Ürünleri inceleyebilir ve sipariş vermeye devam edebilirsiniz."
        }
      </div>
      <div style="margin-top:12px;font-size:15px;line-height:1.8;color:#475569">
        Destek için ${escapeHtml(OFFICIAL_SUPPORT_EMAIL)} adresine yazabilir veya ${escapeHtml(
          OFFICIAL_PHONE
        )} numarasından bize ulaşabilirsiniz.
      </div>
      <div style="margin-top:20px">
        <a href="${escapeHtml(
          unsubscribeUrl
        )}" style="display:inline-block;border-radius:999px;background:${BRAND_COLOR};color:#ffffff;text-decoration:none;font-weight:700;padding:12px 18px;font-size:14px">
          Duyurulardan çık
        </a>
      </div>
      <div style="margin-top:12px;font-size:12px;line-height:1.8;color:#64748b">
        Bu bağlantı yalnızca bakım ve site durumu duyurularından çıkış yapmak içindir.
      </div>
    </div>
  `;

  const html = buildEmailShell({
    badgeLabel: "CepLife Site Duyurusu",
    preheader: enabled
      ? "CepLife geçici olarak bakım moduna alındı."
      : "CepLife bakım çalışmasını tamamladı ve yeniden açıldı.",
    heading,
    intro,
    bodyHtml,
    footerNote:
      "Bu bildirim yalnızca bakım ve site durumu duyuruları için gönderilmiştir.",
  });

  const text = [
    `Merhaba ${fullName},`,
    "",
    enabled
      ? "CepLife geçici olarak bakım moduna alınmıştır."
      : "CepLife yeniden yayındadır.",
    `Destek: ${OFFICIAL_SUPPORT_EMAIL}`,
    `Telefon: ${OFFICIAL_PHONE}`,
    "",
    `Bu duyuruları almak istemiyorsanız: ${unsubscribeUrl}`,
  ].join("\n");

  return sendEmail({
    to: email,
    subject,
    html,
    text,
  });
}
