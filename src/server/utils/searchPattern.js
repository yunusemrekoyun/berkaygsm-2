/**
 * Turns free text from a search box into a safe, case-insensitive MongoDB
 * regex. User input is always escaped (no regex injection / ReDoS), capped in
 * length, and the Turkish dotted/dotless i pairs match each other so "iphone"
 * finds "İPHONE" and "kılıf" finds "KILIF".
 */

export const MAX_SEARCH_LENGTH = 80;

const SPECIAL_CHARS = /[.*+?^${}()|[\]\\/-]/g;
const I_VARIANTS = /[iıİI]/g;

export function escapeRegex(value) {
  return String(value ?? "").replace(SPECIAL_CHARS, "\\$&");
}

export function normalizeSearchText(value) {
  return String(value ?? "")
    .normalize("NFC")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_SEARCH_LENGTH);
}

/** Pattern source for `{ $regex: pattern, $options: "i" }`, or "" for no search. */
export function buildSearchPattern(value) {
  const text = normalizeSearchText(value);
  if (!text) return "";
  return escapeRegex(text).replace(I_VARIANTS, "[iıİI]");
}

/** `{ $regex, $options }` condition, or null when the input is empty. */
export function buildSearchCondition(value) {
  const pattern = buildSearchPattern(value);
  return pattern ? { $regex: pattern, $options: "i" } : null;
}
