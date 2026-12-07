// Turkish labels for payment review reasons and payment/order states.
// Shared by the server (owner e-mails) and the storefront/admin screens.

export const PAYMENT_REVIEW_REASON_LABELS = Object.freeze({
  AMOUNT_MISMATCH: "Ödenen tutar sipariş tutarından düşük",
  CURRENCY_MISMATCH: "Ödeme TL dışında bir para birimiyle yapılmış",
  REFERENCE_MISMATCH: "Paynet kaydı bu ödeme oturumuyla eşleşmiyor",
  ORPHAN_PAYMENT: "Sistemde karşılığı olmayan referansla başarılı ödeme",
  PAYNET_UNVERIFIABLE: "Ödeme 30 dakika boyunca Paynet üzerinden doğrulanamadı",
  FINALIZE_ERROR: "Ödeme doğrulandı ancak sipariş otomatik oluşturulamadı",
  // Eski kayıtlar için
  LATE_SUCCESS_AFTER_CLOSED_SESSION: "Süresi dolmuş oturuma gelen ödeme",
  PAYNET_VERIFICATION_FAILED: "Paynet doğrulaması başarısız",
  SESSION_EXPIRED_AFTER_PAYMENT: "Oturum süresi dolduktan sonra ödeme",
  ORDER_SNAPSHOT_DRIFT: "Ödeme sonrası sipariş özeti değişti",
  MANUAL_REVIEW: "Manuel kontrol",
});

export function formatPaymentReviewReason(code) {
  const key = String(code || "").trim().toUpperCase();
  return PAYMENT_REVIEW_REASON_LABELS[key] || "Manuel kontrol";
}

export const ORDER_STATUS_LABELS = Object.freeze({
  pending: "Beklemede",
  paid: "Ödendi",
  shipped: "Kargolandı",
  completed: "Tamamlandı",
  cancelled: "İptal edildi",
});

export const PAYMENT_STATUS_LABELS = Object.freeze({
  success: "Ödeme alındı",
  paid: "Ödeme alındı",
  pending: "Ödeme bekleniyor",
  failed: "Ödeme başarısız",
  refunded: "İade edildi",
  cancelled: "İptal edildi",
});

export function formatOrderStatus(value) {
  const key = String(value || "").trim().toLowerCase();
  return ORDER_STATUS_LABELS[key] || "-";
}

export function formatPaymentStatus(value) {
  const key = String(value || "").trim().toLowerCase();
  return PAYMENT_STATUS_LABELS[key] || "-";
}

// Fixed customer-facing texts for the payment result page. The redirect URL
// only carries the reason code, never free text.
export const PAYMENT_FAILURE_MESSAGES = Object.freeze({
  failed: "Ödeme tamamlanamadı. Kartınızdan çekim yapılmadıysa tekrar deneyebilirsiniz.",
  cancelled: "Ödeme iptal edildi. Sepetiniz duruyor, dilediğiniz zaman tekrar deneyebilirsiniz.",
  expired: "Ödeme süresi doldu. Sepetinize dönüp tekrar deneyebilirsiniz.",
  missing_ref: "Ödeme bilgisi bulunamadı. Lütfen tekrar deneyin.",
  not_found: "Ödeme bilgisi bulunamadı. Lütfen tekrar deneyin.",
});

export function formatPaymentFailureMessage(reason) {
  const key = String(reason || "").trim().toLowerCase();
  return PAYMENT_FAILURE_MESSAGES[key] || PAYMENT_FAILURE_MESSAGES.failed;
}
