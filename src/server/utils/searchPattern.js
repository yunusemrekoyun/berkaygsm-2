/**
 * Turns free text from a search box into a safe, case-insensitive MongoDB
 * regex. User input is always escaped (no regex injection / ReDoS), capped in
 * length, and the Turkish dotted/dotless i pairs match each other so "iphone"
 * finds "İPHONE" and "kılıf" finds "KILIF". Accented letters also match their
 * decomposed spelling ("Ö" stored as "O" + U+0308), so names saved in NFD
 * are found without touching the stored data.
 */

import { toNFC } from "./unicodeText.js";

export const MAX_SEARCH_LENGTH = 80;

const SPECIAL_CHARS = /[.*+?^${}()|[\]\\/-]/g;
const I_VARIANTS = /^[iıİI]$/;
// "İ" decomposes to "I" + U+0307 (combining dot above). The mark is a literal
// character: MongoDB's PCRE does not understand "\u" escapes.
const I_PATTERN = "[iıİI]̇?";

export function escapeRegex(value) {
  return String(value ?? "").replace(SPECIAL_CHARS, "\\$&");
}

export function normalizeSearchText(value) {
  return toNFC(String(value ?? ""))
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_SEARCH_LENGTH);
}

// Both cases spelled out: case-insensitive matching of non-ASCII letters is
// not guaranteed in every regex engine.
function caseClass(char) {
  const variants = new Set([char, char.toLowerCase(), char.toUpperCase()]);
  const single = [...variants].filter((item) => Array.from(item).length === 1);
  return single.length > 1 ? `[${single.join("")}]` : escapeRegex(char);
}

/** Pattern for one character of the composed (NFC) search text. */
function charPattern(char) {
  if (I_VARIANTS.test(char)) return I_PATTERN;
  const decomposed = char.normalize("NFD");
  if (decomposed === char) return escapeRegex(char);
  const [base, ...marks] = Array.from(decomposed);
  return `(?:${caseClass(char)}|${caseClass(base)}${marks.join("")})`;
}

/** Pattern source for `{ $regex: pattern, $options: "i" }`, or "" for no search. */
export function buildSearchPattern(value) {
  const text = normalizeSearchText(value);
  if (!text) return "";
  return Array.from(text).map(charPattern).join("");
}

/** `{ $regex, $options }` condition, or null when the input is empty. */
export function buildSearchCondition(value) {
  const pattern = buildSearchPattern(value);
  return pattern ? { $regex: pattern, $options: "i" } : null;
}
