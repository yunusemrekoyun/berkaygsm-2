// Splits a single "Ad Soyad" input into first and last name. The last word is
// not padded with a placeholder: a missing surname comes back as "".
export function splitFullName(value) {
  const parts = String(value || "").trim().split(/\s+/).filter(Boolean);
  const [firstName = "", ...rest] = parts;
  return { firstName, lastName: rest.join(" ") };
}

export function hasFirstAndLastName(value) {
  const { firstName, lastName } = splitFullName(value);
  return Boolean(firstName && lastName);
}
