// Folds text for case-insensitive search in Turkish.
// "İ".toLowerCase() gives "i" + U+0307 (combining dot), so "İphone" would
// never match "iphone". Drop that dot and treat "ı" as "i", the same way the
// server search treats İ/I/ı/i as one letter.
export function foldSearchText(value) {
  return String(value ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/̇/g, "")
    .replace(/ı/g, "i")
    .normalize("NFC");
}

export function matchesSearchText(text, query) {
  const needle = foldSearchText(query).trim();
  if (!needle) return true;
  return foldSearchText(text).includes(needle);
}
