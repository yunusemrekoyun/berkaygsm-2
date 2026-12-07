import {
  buildEmailShell,
  escapeHtml,
  getPublicSiteUrl,
  sendEmail,
} from "../emailService.js";

const BRAND_COLOR = "#0c4a6e";
const BRAND_BORDER = "#bae6fd";
const BADGE_LABEL = "CepLife Hesap Güvenliği";

function recipientOf(user) {
  return String(user?.email || "").trim().toLowerCase();
}

function greetingName(user) {
  return String(user?.firstName || "").trim() || "Değerli müşterimiz";
}

export function buildPasswordResetUrl(token) {
  return `${getPublicSiteUrl()}/reset-password?token=${encodeURIComponent(token)}`;
}

export function buildPasswordResetEmail({ user, resetUrl, validMinutes = 30 }) {
  const name = greetingName(user);
  const subject = "CepLife şifre sıfırlama bağlantınız";
  const bodyHtml = `
    <div style="margin-top:22px;padding:24px;border:1px solid ${BRAND_BORDER};border-radius:20px;background:#ffffff">
      <div style="font-size:16px;line-height:1.8;color:#334155">Merhaba ${escapeHtml(name)},</div>
      <div style="margin-top:12px;font-size:15px;line-height:1.8;color:#475569">
        CepLife hesabınız için şifre sıfırlama talebi aldık. Yeni şifrenizi belirlemek için aşağıdaki butona tıklayın.
        Bağlantı ${escapeHtml(String(validMinutes))} dakika boyunca geçerlidir ve yalnızca bir kez kullanılabilir.
      </div>
      <div style="margin-top:20px">
        <a href="${escapeHtml(resetUrl)}" style="display:inline-block;border-radius:999px;background:${BRAND_COLOR};color:#ffffff;text-decoration:none;font-weight:700;padding:12px 18px;font-size:14px">
          Yeni şifre belirle
        </a>
      </div>
      <div style="margin-top:16px;font-size:13px;line-height:1.8;color:#64748b;word-break:break-all">
        Buton çalışmazsa bu bağlantıyı tarayıcınıza yapıştırın:<br />${escapeHtml(resetUrl)}
      </div>
      <div style="margin-top:12px;font-size:13px;line-height:1.8;color:#64748b">
        Bu talebi siz yapmadıysanız bu e-postayı dikkate almayın; şifreniz değişmeyecektir.
      </div>
    </div>
  `;

  const html = buildEmailShell({
    badgeLabel: BADGE_LABEL,
    preheader: "Şifrenizi sıfırlamak için bağlantınız hazır.",
    heading: "Şifrenizi sıfırlayın",
    intro: "Hesabınıza yeniden erişmek için yeni bir şifre belirleyebilirsiniz.",
    bodyHtml,
  });

  const text = [
    `Merhaba ${name},`,
    "",
    "CepLife hesabınız için şifre sıfırlama talebi aldık.",
    `Yeni şifrenizi belirlemek için: ${resetUrl}`,
    `Bağlantı ${validMinutes} dakika geçerlidir ve yalnızca bir kez kullanılabilir.`,
    "",
    "Bu talebi siz yapmadıysanız bu e-postayı dikkate almayın.",
  ].join("\n");

  return { subject, html, text };
}

export function buildPasswordChangedEmail({ user }) {
  const name = greetingName(user);
  const subject = "CepLife şifreniz değiştirildi";
  const bodyHtml = `
    <div style="margin-top:22px;padding:24px;border:1px solid ${BRAND_BORDER};border-radius:20px;background:#ffffff">
      <div style="font-size:16px;line-height:1.8;color:#334155">Merhaba ${escapeHtml(name)},</div>
      <div style="margin-top:12px;font-size:15px;line-height:1.8;color:#475569">
        CepLife hesabınızın şifresi az önce değiştirildi. Güvenliğiniz için diğer cihazlardaki oturumlar kapatıldı.
      </div>
      <div style="margin-top:12px;font-size:15px;line-height:1.8;color:#475569">
        Bu değişikliği siz yapmadıysanız hemen “Şifremi unuttum” adımıyla yeni bir şifre belirleyin ve bizimle iletişime geçin.
      </div>
    </div>
  `;

  const html = buildEmailShell({
    badgeLabel: BADGE_LABEL,
    preheader: "Hesap şifreniz değiştirildi.",
    heading: "Şifreniz değiştirildi",
    intro: "Hesabınızda yapılan bu güvenlik değişikliği hakkında sizi bilgilendirmek istedik.",
    bodyHtml,
  });

  const text = [
    `Merhaba ${name},`,
    "",
    "CepLife hesabınızın şifresi az önce değiştirildi. Diğer cihazlardaki oturumlar kapatıldı.",
    "Bu değişikliği siz yapmadıysanız hemen yeni bir şifre belirleyin ve bizimle iletişime geçin.",
  ].join("\n");

  return { subject, html, text };
}

export async function sendPasswordResetEmail({ user, resetUrl, validMinutes }) {
  const to = recipientOf(user);
  if (!to) return { ok: false, skipped: true };
  return sendEmail({ to, ...buildPasswordResetEmail({ user, resetUrl, validMinutes }) });
}

export async function sendPasswordChangedEmail({ user }) {
  const to = recipientOf(user);
  if (!to) return { ok: false, skipped: true };
  return sendEmail({ to, ...buildPasswordChangedEmail({ user }) });
}

// Shows only the first letter of the local part, so a notice sent to the old
// address does not hand the full new address to whoever reads that inbox.
export function maskEmailAddress(email) {
  const value = String(email || "").trim().toLowerCase();
  const at = value.lastIndexOf("@");
  if (at <= 0) return "";
  return `${value[0]}***${value.slice(at)}`;
}

export function buildEmailChangedEmail({ user, newEmail }) {
  const name = greetingName(user);
  const maskedNew = maskEmailAddress(newEmail);
  const subject = "CepLife hesabınızın e-posta adresi değiştirildi";
  const newAddressLine = maskedNew
    ? `Hesabınızın yeni e-posta adresi: ${maskedNew}.`
    : "";
  const bodyHtml = `
    <div style="margin-top:22px;padding:24px;border:1px solid ${BRAND_BORDER};border-radius:20px;background:#ffffff">
      <div style="font-size:16px;line-height:1.8;color:#334155">Merhaba ${escapeHtml(name)},</div>
      <div style="margin-top:12px;font-size:15px;line-height:1.8;color:#475569">
        CepLife hesabınızın e-posta adresi az önce değiştirildi. Bundan sonra hesap bildirimleri ve şifre sıfırlama bağlantıları yeni adrese gönderilecek.
        ${escapeHtml(newAddressLine)}
      </div>
      <div style="margin-top:12px;font-size:15px;line-height:1.8;color:#475569">
        Bu değişikliği siz yapmadıysanız lütfen hemen bizimle iletişime geçin.
      </div>
    </div>
  `;

  const html = buildEmailShell({
    badgeLabel: BADGE_LABEL,
    preheader: "Hesabınızın e-posta adresi değiştirildi.",
    heading: "E-posta adresiniz değiştirildi",
    intro: "Hesabınızda yapılan bu güvenlik değişikliği hakkında sizi bilgilendirmek istedik.",
    bodyHtml,
  });

  const text = [
    `Merhaba ${name},`,
    "",
    "CepLife hesabınızın e-posta adresi az önce değiştirildi.",
    ...(newAddressLine ? [newAddressLine] : []),
    "Bu değişikliği siz yapmadıysanız lütfen hemen bizimle iletişime geçin.",
  ].join("\n");

  return { subject, html, text };
}

/** Sent to the previous address after an e-mail change. */
export async function sendEmailChangedEmail({ user, previousEmail, newEmail }) {
  const to = String(previousEmail || "").trim().toLowerCase();
  if (!to) return { ok: false, skipped: true };
  return sendEmail({ to, ...buildEmailChangedEmail({ user, newEmail }) });
}
