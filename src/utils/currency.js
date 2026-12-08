// Tek ortak TL biçimlendirici: ₺2.049,99 gibi Türkçe gösterim.
const TRY_FORMATTER = new Intl.NumberFormat("tr-TR", {
  style: "currency",
  currency: "TRY",
});

export function formatTRY(value) {
  const amount = Number(value);
  return TRY_FORMATTER.format(Number.isFinite(amount) ? amount : 0);
}
