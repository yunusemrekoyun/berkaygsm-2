/**
 * Türkiye telefon numarası normalizasyonu — tek doğruluk kaynağı.
 *
 * Sunucu (SMS, MNG Kargo) ve istemci tarafında aynı kural kullanılır.
 * Kabul edilen girişler (boşluk, tire, parantez serbest):
 *   "+90 532 123 45 67", "905321234567", "00905321234567",
 *   "0532 123 45 67", "05321234567", "5321234567", "+90 0532 ..."
 */

/**
 * Numarayı 10 haneli yerel biçime çevirir (ülke kodu ve baştaki 0 olmadan).
 * Mobil/sabit ayrımı yapmaz. Geçersizse null döner.
 * @param {unknown} input
 * @returns {string|null}
 */
export function normalizeTrPhoneLocal(input) {
  if (input === null || input === undefined) return null;
  let digits = String(input).replace(/\D/g, "");
  if (!digits) return null;

  // Uluslararası çıkış öneki: 0090...
  if (digits.startsWith("00")) digits = digits.slice(2);
  // Ülke kodu: 90XXXXXXXXXX veya 900XXXXXXXXXX ("+90 0532..." gibi)
  if (digits.startsWith("90") && (digits.length === 12 || digits.length === 13)) {
    digits = digits.slice(2);
  }
  // Ulusal önek: 0XXXXXXXXXX
  if (digits.startsWith("0") && digits.length === 11) digits = digits.slice(1);

  if (digits.length !== 10 || digits.startsWith("0")) return null;
  return digits;
}

/**
 * İsteğe bağlı telefon alanı için: boşsa ya da çözümlenebilen bir numaraysa
 * true döner. "+90532" gibi eksik numaraları reddeder.
 * @param {unknown} input
 * @returns {boolean}
 */
export function isOptionalTrPhoneValid(input) {
  if (input === null || input === undefined) return true;
  if (!String(input).trim()) return true;
  return normalizeTrPhoneLocal(input) !== null;
}

/**
 * Türk cep telefonunu "5XXXXXXXXX" (10 hane) biçimine çevirir.
 * Cep numarası değilse veya çözümlenemezse null döner.
 * @param {unknown} input
 * @returns {string|null}
 */
export function normalizeTrMobile(input) {
  const local = normalizeTrPhoneLocal(input);
  return local && local.startsWith("5") ? local : null;
}

/**
 * Türk cep telefonunu ülke kodlu "905XXXXXXXXX" biçimine çevirir (SMS API'leri için).
 * @param {unknown} input
 * @returns {string|null}
 */
export function toTrMobileWithCountryCode(input) {
  const mobile = normalizeTrMobile(input);
  return mobile ? `90${mobile}` : null;
}
