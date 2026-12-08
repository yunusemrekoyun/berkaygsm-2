/**
 * Text pasted from other sources (Word, macOS, some keyboards) may arrive in
 * decomposed Unicode (NFD): "Ö" as "O" + U+0308. It looks the same but does not
 * match the composed form in searches or unique indexes, so text is stored
 * composed. Use as a Mongoose setter: `name: { type: String, set: toNFC }`.
 */
export function toNFC(value) {
  return typeof value === "string" ? value.normalize("NFC") : value;
}
