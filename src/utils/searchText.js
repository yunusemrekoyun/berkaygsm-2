/**
 * Client-side search matching for Turkish text. Plain toLowerCase() turns "İ"
 * into "i" + a combining dot and "I" into "i", so "araç içi" never matched
 * "Araç İçi". This folds case the Turkish way and treats the dotted/dotless i
 * pairs as equal, like the server search (src/server/utils/searchPattern.js).
 */
export function foldSearchText(value) {
  return String(value ?? "")
    .normalize("NFC")
    .toLocaleLowerCase("tr-TR")
    .replace(/ı/g, "i")
    .replace(/\s+/g, " ")
    .trim();
}

/** True when `query` is empty or appears in `text`, ignoring Turkish case. */
export function matchesSearchText(text, query) {
  const needle = foldSearchText(query);
  if (!needle) return true;
  return foldSearchText(text).includes(needle);
}
