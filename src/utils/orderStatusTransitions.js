// Which order status changes the admin may make, and what each one does.
// Shared by the API (enforces it) and the admin panel (explains it before the
// change is confirmed).

export const ORDER_STATUSES = ["pending", "paid", "shipped", "completed", "cancelled"];

export const ORDER_STATUS_LABELS = {
  pending: "Beklemede",
  paid: "Ödendi",
  shipped: "Kargolandı",
  completed: "Tamamlandı",
  cancelled: "İptal Edildi",
};

// "cancelled" is final: the customer has already been told, stock is back on
// sale. A shipped order can only move forward (completed) or be cancelled; it
// never goes back to "paid", which would leave a live MNG shipment behind.
const ALLOWED_TRANSITIONS = {
  pending: ["paid", "cancelled"],
  paid: ["shipped", "completed", "cancelled"],
  shipped: ["completed", "cancelled"],
  completed: ["cancelled"],
  cancelled: [],
};

function normalizeStatus(value) {
  return String(value || "").trim().toLowerCase();
}

export function getAllowedNextStatuses(currentStatus) {
  return ALLOWED_TRANSITIONS[normalizeStatus(currentStatus)] || [];
}

/**
 * Returns null when `from -> to` is allowed, otherwise a Turkish reason.
 */
export function getTransitionError(fromStatus, toStatus) {
  const from = normalizeStatus(fromStatus);
  const to = normalizeStatus(toStatus);
  if (!ORDER_STATUSES.includes(to)) return "Geçersiz durum";
  if (from === to) return "Sipariş zaten bu durumda";
  if (!getAllowedNextStatuses(from).includes(to)) {
    const fromLabel = ORDER_STATUS_LABELS[from] || from || "-";
    const toLabel = ORDER_STATUS_LABELS[to] || to;
    return `"${fromLabel}" durumundaki sipariş "${toLabel}" durumuna alınamaz`;
  }
  return null;
}

export function isTransitionAllowed(fromStatus, toStatus) {
  return getTransitionError(fromStatus, toStatus) === null;
}

function isPaid(order) {
  return normalizeStatus(order?.payment?.status) === "success";
}

function hasActiveShipment(order) {
  return normalizeStatus(order?.shipment?.status) === "created" || Boolean(order?.tracking?.shipmentId);
}

/**
 * What happens when the admin moves `order` to `nextStatus`, as short Turkish
 * lines for the confirmation dialog.
 */
export function describeStatusChange(order, nextStatus) {
  const to = normalizeStatus(nextStatus);
  const from = normalizeStatus(order?.status);
  const lines = [];
  const stockApplied = order?.accounting?.stockApplied ?? isPaid(order);

  if (to === "shipped") {
    if (normalizeStatus(order?.shipment?.status) === "created") {
      lines.push("MNG Kargo kaydı zaten var; yeni kayıt açılmaz.");
    } else {
      lines.push("MNG Kargo'da gönderi kaydı oluşturulur.");
    }
    lines.push(
      "Kayıt başarılı olursa müşteriye \"Siparişiniz kargoya verildi\" e-postası gönderilir."
    );
    lines.push("Kayıt oluşturulamazsa sipariş \"Ödendi\" durumunda kalır ve size bildirim gelir.");
  } else if (to === "cancelled") {
    if (stockApplied) lines.push("Ürünler stoğa geri eklenir.");
    if (order?.coupon?.code) lines.push("Kullanılan kupon geri verilir.");
    lines.push("Müşteriye iptal e-postası gönderilir.");
    if (isPaid(order)) {
      lines.push(
        "Ödeme iadesi otomatik yapılmaz: iadeyi Paynet panelinden ayrıca yapmanız gerekir."
      );
    }
    if (hasActiveShipment(order) && from !== "completed") {
      lines.push("MNG kargo kaydı otomatik iptal edilmez; gerekirse MNG panelinden iptal edin.");
    }
    lines.push("İptal edilen sipariş tekrar açılamaz.");
  } else if (to === "paid") {
    lines.push("Ödeme alındı olarak işaretlenir ve ürünler stoktan düşülür.");
    lines.push("Müşteriye e-posta gönderilmez.");
  } else if (to === "completed") {
    lines.push("Sipariş tamamlandı olarak kapatılır.");
    lines.push("Müşteriye e-posta gönderilmez.");
  }

  return lines;
}
