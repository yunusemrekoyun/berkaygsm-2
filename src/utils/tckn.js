/**
 * Fatura kimliği (T.C. kimlik no / vergi kimlik no) doğrulama — tek doğruluk kaynağı.
 * İstemci (ödeme formu) ve sunucu (sipariş/fatura) aynı kuralı kullanır.
 */

/** e-Arşiv faturada kimlik no bildirmeyen bireysel alıcılar için kullanılan değer. */
export const DEFAULT_INVOICE_IDENTITY = "11111111111";

function onlyDigits(value) {
  return String(value ?? "").replace(/\D+/g, "");
}

/**
 * Resmî algoritmaya göre T.C. kimlik numarası kontrolü.
 * - 11 hane, ilk hane 0 olamaz
 * - 10. hane: ((1+3+5+7+9. haneler) * 7 - (2+4+6+8. haneler)) mod 10
 * - 11. hane: ilk 10 hanenin toplamı mod 10
 * @param {unknown} value
 * @returns {boolean}
 */
export function isValidTckn(value) {
  const raw = String(value ?? "").trim();
  if (!/^\d{11}$/.test(raw)) return false;
  const d = raw.split("").map(Number);
  if (d[0] === 0) return false;

  const odd = d[0] + d[2] + d[4] + d[6] + d[8];
  const even = d[1] + d[3] + d[5] + d[7];
  const tenth = (((odd * 7 - even) % 10) + 10) % 10;
  if (tenth !== d[9]) return false;

  const firstTenSum = d.slice(0, 10).reduce((sum, n) => sum + n, 0);
  return firstTenSum % 10 === d[10];
}

/**
 * Gelir İdaresi algoritmasına göre 10 haneli vergi kimlik numarası kontrolü.
 * @param {unknown} value
 * @returns {boolean}
 */
export function isValidVkn(value) {
  const raw = String(value ?? "").trim();
  if (!/^\d{10}$/.test(raw)) return false;
  const d = raw.split("").map(Number);

  let sum = 0;
  for (let i = 0; i < 9; i += 1) {
    const tmp = (d[i] + (9 - i)) % 10;
    let v = (tmp * 2 ** (9 - i)) % 9;
    if (tmp !== 0 && v === 0) v = 9;
    sum += v;
  }
  const check = (10 - (sum % 10)) % 10;
  return check === d[9];
}

/**
 * Ödeme formundaki fatura kimliğini normalleştirir.
 * - Boş → "11111111111" (bireysel, kimlik bildirilmedi)
 * - 11 hane → geçerli T.C. kimlik numarası olmalı
 * - 10 hane → yalnızca allowCompany açıksa kabul edilir ve geçerli vergi kimlik
 *   numarası olmalıdır (şirket). Sunucu kurumsal faturayı (unvan, vergi dairesi)
 *   desteklemeden açılmamalıdır; aksi hâlde müşteri bireysel fatura alır.
 *
 * @param {unknown} value
 * @param {{ allowCompany?: boolean }} [options]
 * @returns {{ valid: boolean, identityNumber: string|null, type: "default"|"individual"|"company"|null, message: string }}
 */
export function normaliseInvoiceIdentity(value, { allowCompany = false } = {}) {
  const raw = String(value ?? "").trim();
  const digits = onlyDigits(raw);

  if (!raw) {
    return {
      valid: true,
      identityNumber: DEFAULT_INVOICE_IDENTITY,
      type: "default",
      message: "",
    };
  }

  if (digits !== raw.replace(/\s+/g, "")) {
    return {
      valid: false,
      identityNumber: null,
      type: null,
      message: "Kimlik numarası yalnızca rakamlardan oluşmalıdır.",
    };
  }

  if (digits === DEFAULT_INVOICE_IDENTITY) {
    return {
      valid: true,
      identityNumber: DEFAULT_INVOICE_IDENTITY,
      type: "default",
      message: "",
    };
  }

  if (digits.length === 11) {
    return isValidTckn(digits)
      ? { valid: true, identityNumber: digits, type: "individual", message: "" }
      : {
          valid: false,
          identityNumber: null,
          type: null,
          message: "Geçerli bir T.C. kimlik numarası girin.",
        };
  }

  if (digits.length === 10 && allowCompany) {
    return isValidVkn(digits)
      ? { valid: true, identityNumber: digits, type: "company", message: "" }
      : {
          valid: false,
          identityNumber: null,
          type: null,
          message: "Geçerli bir vergi kimlik numarası girin.",
        };
  }

  return {
    valid: false,
    identityNumber: null,
    type: null,
    message: allowCompany
      ? "T.C. kimlik numarası 11, vergi kimlik numarası 10 haneli olmalıdır."
      : "T.C. kimlik numarası 11 haneli olmalıdır.",
  };
}
