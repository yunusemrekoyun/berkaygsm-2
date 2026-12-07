// One place for how account e-mail addresses are compared and stored.
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_EMAIL_LENGTH = 254;

export function normalizeAccountEmail(value) {
  if (typeof value !== "string") return "";
  return value.trim().toLowerCase();
}

export function isValidAccountEmail(value) {
  const email = normalizeAccountEmail(value);
  return Boolean(email) && email.length <= MAX_EMAIL_LENGTH && EMAIL_PATTERN.test(email);
}
