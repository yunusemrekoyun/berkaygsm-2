// Admin order search: turns the list/export query string into a Mongo filter.
// Pure functions; the controller supplies the matching registered user ids.

export const ORDER_STATUSES = ["pending", "paid", "shipped", "completed", "cancelled"];

const MAX_QUERY_LENGTH = 80;
// Turkey has used a fixed UTC+3 offset since 2016.
const SHOP_UTC_OFFSET = "+03:00";

// Case-insensitive classes for Turkish letters the regex "i" flag does not fold.
const TURKISH_FOLD = {
  i: "[iİıI]",
  ı: "[iİıI]",
  İ: "[iİıI]",
  I: "[iİıI]",
  ş: "[şŞ]",
  Ş: "[şŞ]",
  ç: "[çÇ]",
  Ç: "[çÇ]",
  ğ: "[ğĞ]",
  Ğ: "[ğĞ]",
  ö: "[öÖ]",
  Ö: "[öÖ]",
  ü: "[üÜ]",
  Ü: "[üÜ]",
};

export function escapeRegex(value) {
  return String(value ?? "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Regex source matching the text case-insensitively, Turkish letters included. */
export function buildTextPattern(value) {
  return Array.from(String(value ?? "").trim())
    .map((char) => TURKISH_FOLD[char] || escapeRegex(char))
    .join("")
    .replace(/\s+/g, "\\s+");
}

/**
 * National part of a phone number (last 10 digits, without 0 / 90 prefix),
 * or "" when the input does not look like a phone number.
 */
export function normalizePhoneDigits(value) {
  let digits = String(value ?? "").replace(/\D/g, "");
  if (digits.length < 4) return "";
  if (digits.startsWith("90") && digits.length === 12) digits = digits.slice(2);
  if (digits.startsWith("0") && digits.length === 11) digits = digits.slice(1);
  return digits;
}

/** Matches stored phones in any format ("0532 123 45 67", "+905321234567", ...). */
export function buildPhonePattern(digits) {
  return digits.split("").join("\\D*");
}

function looksLikePhoneQuery(q) {
  return /^[\d\s()+-]+$/.test(q) && normalizePhoneDigits(q).length >= 4;
}

/** Order numbers look like "AYY-20261021-948DF0"; ignore separators while matching. */
/**
 * Order numbers look like AYY-20261208-A1B2C3. A query without digits and
 * without a "XXX-" prefix is a name/e-mail search: matching its letters
 * against the hex suffix would only bring unrelated orders ("Ece", "Bade").
 */
export function looksLikeOrderNumberQuery(q) {
  const query = String(q ?? "").trim();
  return /\d/.test(query) || /^[A-Za-z]{2,4}-/.test(query);
}

export function buildOrderNumberPattern(q) {
  const compact = String(q ?? "").replace(/[^a-zA-Z0-9]/g, "");
  if (!compact) return "";
  return compact.split("").join("[-\\s]*");
}

function parseDay(value) {
  const raw = String(value ?? "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const date = new Date(`${raw}T00:00:00${SHOP_UTC_OFFSET}`);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** { $gte, $lt } for whole days in shop time, or null. "to" is inclusive. */
export function buildDateRange(from, to) {
  const start = parseDay(from);
  const endDay = parseDay(to);
  if (!start && !endDay) return null;
  const range = {};
  if (start) range.$gte = start;
  if (endDay) range.$lt = new Date(endDay.getTime() + 24 * 60 * 60 * 1000);
  return range;
}

export function normalizeSearchQuery(value) {
  return String(value ?? "").trim().slice(0, MAX_QUERY_LENGTH);
}

/**
 * Text conditions for `q` without the registered-user part; the controller
 * adds `{ user: { $in: ids } }` for users whose name/e-mail/phone matches.
 * @returns {object[]} conditions to be OR-ed
 */
export function buildTextConditions(q) {
  const query = normalizeSearchQuery(q);
  if (!query) return [];

  const conditions = [];
  const numberPattern = looksLikeOrderNumberQuery(query)
    ? buildOrderNumberPattern(query)
    : "";
  if (numberPattern) {
    conditions.push({ orderNumber: { $regex: numberPattern, $options: "i" } });
  }

  if (looksLikePhoneQuery(query)) {
    const phonePattern = buildPhonePattern(normalizePhoneDigits(query));
    conditions.push(
      { "customer.phone": { $regex: phonePattern } },
      { "address.phone": { $regex: phonePattern } }
    );
    return conditions;
  }

  const textPattern = buildTextPattern(query);
  conditions.push(
    { "customer.fullName": { $regex: textPattern, $options: "i" } },
    { "address.fullName": { $regex: textPattern, $options: "i" } },
    { "customer.email": { $regex: textPattern, $options: "i" } },
    { "payment.payer.email": { $regex: textPattern, $options: "i" } }
  );
  return conditions;
}

/** User filter for registered customers matching `q` (name, e-mail, phone). */
export function buildUserMatchFilter(q) {
  const query = normalizeSearchQuery(q);
  if (!query) return null;
  if (looksLikePhoneQuery(query)) {
    return { phone: { $regex: buildPhonePattern(normalizePhoneDigits(query)) } };
  }
  const pattern = buildTextPattern(query);
  const conditions = [
    { firstName: { $regex: pattern, $options: "i" } },
    { lastName: { $regex: pattern, $options: "i" } },
    { email: { $regex: pattern, $options: "i" } },
  ];
  const parts = query.split(/\s+/).filter(Boolean);
  if (parts.length > 1) {
    conditions.push({
      firstName: { $regex: buildTextPattern(parts.slice(0, -1).join(" ")), $options: "i" },
      lastName: { $regex: buildTextPattern(parts[parts.length - 1]), $options: "i" },
    });
  }
  return { $or: conditions };
}

/**
 * @param {object} query - { q, status, from, to, user }
 * @param {object} [options]
 * @param {string[]} [options.matchedUserIds] - registered users matching q
 */
export function buildAdminOrderFilter(query = {}, { matchedUserIds = [] } = {}) {
  const filter = {};

  const status = String(query.status ?? "").trim().toLowerCase();
  if (ORDER_STATUSES.includes(status)) filter.status = status;

  if (query.user && /^[a-f\d]{24}$/i.test(String(query.user))) {
    filter.user = String(query.user);
  }

  const range = buildDateRange(query.from, query.to);
  if (range) filter.createdAt = range;

  const conditions = buildTextConditions(query.q);
  if (conditions.length) {
    if (matchedUserIds.length) conditions.push({ user: { $in: matchedUserIds } });
    filter.$or = conditions;
  }

  return filter;
}
