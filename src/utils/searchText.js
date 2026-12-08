// Case-insensitive search matching for Turkish text, shared by the shop and
// the admin pickers. Plain toLowerCase() turns "İ" into "i" + U+0307
// (combining dot), so "İphone" never matched "iphone". Fold case the Turkish
// way, drop that dot, and treat the dotted/dotless i pairs as one letter, like
// the server search (src/server/utils/searchPattern.js).
export function foldSearchText(value) {
  return String(value ?? "")
    .normalize("NFC")
    .toLocaleLowerCase("tr-TR")
    .normalize("NFD")
    .replace(/̇/g, "")
    .normalize("NFC")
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
