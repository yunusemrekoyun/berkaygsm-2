import { normalizeTrMobile } from "./phone.js";

const EMAIL_RE = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)*\.[^\s@.]{2,}$/;

export function isValidEmail(value) {
  return EMAIL_RE.test(String(value ?? "").trim());
}

/**
 * Misafir ödeme formunu doğrular. Alan adı → Türkçe hata mesajı döner;
 * boş nesne formun gönderilebilir olduğu anlamına gelir.
 * Form alanları: fullName, email, phone, country, addressLine1, city, state (ilçe).
 * @param {Record<string, string>} form
 * @returns {Record<string, string>}
 */
export function validateGuestCheckoutForm(form) {
  const value = (key) => String(form?.[key] ?? "").trim();
  const errors = {};

  const fullName = value("fullName");
  if (!fullName) errors.fullName = "Ad soyad zorunludur.";
  else if (fullName.split(/\s+/).length < 2)
    errors.fullName = "Lütfen adınızı ve soyadınızı birlikte yazın.";

  const email = value("email");
  if (!email) errors.email = "E-posta adresi zorunludur.";
  else if (!isValidEmail(email))
    errors.email = "Geçerli bir e-posta adresi girin.";

  const phone = value("phone");
  if (!phone || phone === "+90") errors.phone = "Cep telefonu zorunludur.";
  else if (!normalizeTrMobile(phone))
    errors.phone = "Geçerli bir cep telefonu girin (05xx xxx xx xx).";

  if (!value("country")) errors.country = "Ülke zorunludur.";
  if (!value("addressLine1"))
    errors.addressLine1 = "Açık adres zorunludur.";
  if (!value("city")) errors.city = "İl zorunludur.";
  if (!value("state")) errors.state = "İlçe zorunludur.";

  return errors;
}

/**
 * Telefonu sunucuya gönderilecek "+905XXXXXXXXX" biçimine çevirir.
 * Geçersizse boş string döner.
 */
export function normaliseGuestPhone(value) {
  const mobile = normalizeTrMobile(value);
  return mobile ? `+90${mobile}` : "";
}
