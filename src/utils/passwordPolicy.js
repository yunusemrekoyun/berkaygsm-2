const MIN_PASSWORD_LENGTH = 8;
// Unicode-aware so Turkish capitals (İ, Ş, Ğ, Ç, Ö, Ü) count as uppercase
// and Turkish letters are not treated as special characters.
const UPPERCASE_REGEX = /\p{Lu}/u;
const SPECIAL_CHAR_REGEX = /[^\p{L}\p{N}]/u;

export function validatePasswordPolicy(value) {
  const password = String(value || "");
  if (password.length < MIN_PASSWORD_LENGTH) {
    return {
      ok: false,
      message: `Şifre en az ${MIN_PASSWORD_LENGTH} karakter olmalı.`,
    };
  }
  if (!UPPERCASE_REGEX.test(password)) {
    return {
      ok: false,
      message: "Şifre en az bir büyük harf içermelidir.",
    };
  }
  if (!SPECIAL_CHAR_REGEX.test(password)) {
    return {
      ok: false,
      message: "Şifre en az bir özel karakter içermelidir.",
    };
  }
  return { ok: true, message: "" };
}

export function getPasswordPolicyHint() {
  return "Şifre en az 8 karakter, en az 1 büyük harf ve 1 özel karakter içermelidir.";
}
