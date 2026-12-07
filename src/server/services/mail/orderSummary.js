// Order fragments shared by the "order received" and "shipped" e-mails:
// customer lookup, status label, address line, item and pricing tables.
import { escapeHtml, formatMoney } from "../emailService.js";
import { BRAND_COLOR } from "./brand.js";

export function getOrderStatusLabel(order) {
  if (order?.status === "paid" || order?.payment?.status === "success") {
    return "Ödeme alındı";
  }
  if (order?.status === "pending") return "Onay bekleniyor";
  if (order?.status === "shipped") return "Kargoya verildi";
  if (order?.status === "completed") return "Tamamlandı";
  if (order?.status === "cancelled") return "İptal edildi";
  return "İşleme alındı";
}

export function getOrderAddress(order) {
  return [
    order?.address?.addressLine,
    order?.address?.district,
    order?.address?.city,
    order?.address?.postalCode,
  ]
    .filter(Boolean)
    .join(", ");
}

export function getOrderCustomerEmail(order, user) {
  return String(
    user?.email ||
      order?.customer?.email ||
      order?.payment?.payer?.email ||
      ""
  ).trim();
}

export function getOrderCustomerName(order, user, fallback = "Müşterimiz") {
  return String(
    order?.customer?.fullName ||
    order?.address?.fullName ||
      `${user?.firstName || ""} ${user?.lastName || ""}`.trim() ||
      fallback
  ).trim();
}

export function getCampaignRows(order) {
  const rows = [];
  const standardDiscountAmount = Number(order?.pricing?.standardDiscountAmount || 0);
  const stackedDiscountAmount = Number(order?.pricing?.stackedDiscountAmount || 0);
  const couponDiscountAmount = Number(order?.pricing?.couponDiscountAmount || 0);

  if (standardDiscountAmount > 0) {
    rows.push({
      label: "Kampanya indirimi",
      amount: -standardDiscountAmount,
    });
  }
  if (stackedDiscountAmount > 0) {
    rows.push({
      label: "Ek kampanya indirimi",
      amount: -stackedDiscountAmount,
    });
  }
  if (couponDiscountAmount > 0) {
    const couponCode = String(order?.coupon?.code || "").trim();
    rows.push({
      label: couponCode ? `Kupon indirimi (${couponCode})` : "Kupon indirimi",
      amount: -couponDiscountAmount,
    });
  }

  return rows;
}

export function formatOrderItemsHtml(items = []) {
  return (items || [])
    .map((item) => {
      const variantParts = [
        item?.variant?.color,
        item?.variant?.size,
        item?.variant?.attribute,
      ].filter(Boolean);
      return `
        <tr>
          <td style="padding:14px 16px;border-bottom:1px solid #e0f2fe;vertical-align:top">
            <div style="font-weight:700;color:${BRAND_COLOR};font-size:14px">
              ${escapeHtml(item?.name || "Ürün")}
            </div>
            ${
              variantParts.length
                ? `<div style="margin-top:4px;color:#475569;font-size:12px">${escapeHtml(
                    variantParts.join(" / ")
                  )}</div>`
                : ""
            }
          </td>
          <td style="padding:14px 16px;border-bottom:1px solid #e0f2fe;text-align:center;color:#0f172a;font-size:13px">
            ${escapeHtml(item?.qty || 1)}
          </td>
          <td style="padding:14px 16px;border-bottom:1px solid #e0f2fe;text-align:right;color:#0f172a;font-size:13px">
            ${escapeHtml(formatMoney(item?.unitPrice))}
          </td>
          <td style="padding:14px 16px;border-bottom:1px solid #e0f2fe;text-align:right;color:${BRAND_COLOR};font-size:13px;font-weight:700">
            ${escapeHtml(formatMoney(Number(item?.unitPrice || 0) * Number(item?.qty || 1)))}
          </td>
        </tr>
      `;
    })
    .join("");
}

export function formatOrderItemsText(items = []) {
  return (items || [])
    .map((item) => {
      const variantParts = [
        item?.variant?.color,
        item?.variant?.size,
        item?.variant?.attribute,
      ].filter(Boolean);
      return `- ${item?.name || "Ürün"} x ${item?.qty || 1}${
        variantParts.length ? ` (${variantParts.join(" / ")})` : ""
      } | ${formatMoney(Number(item?.unitPrice || 0) * Number(item?.qty || 1))}`;
    })
    .join("\n");
}

export function formatPricingTableHtml(order) {
  const campaignRows = getCampaignRows(order);
  const rows = [
    {
      label: "Ara toplam",
      value: formatMoney(order?.subtotal),
    },
    {
      label: order?.shippingName || "Kargo",
      value: formatMoney(order?.shipping),
    },
    ...campaignRows.map((row) => ({
      label: row.label,
      value: `-${formatMoney(Math.abs(row.amount))}`,
    })),
    {
      label: "Genel toplam",
      value: formatMoney(order?.total),
      strong: true,
    },
  ];

  return rows
    .map(
      (row) => `
        <tr>
          <td style="padding:10px 0;color:${row.strong ? BRAND_COLOR : "#475569"};font-weight:${row.strong ? "700" : "500"}">${escapeHtml(
            row.label
          )}</td>
          <td style="padding:10px 0;text-align:right;color:${row.strong ? BRAND_COLOR : "#0f172a"};font-weight:${row.strong ? "700" : "600"}">${escapeHtml(
            row.value
          )}</td>
        </tr>
      `
    )
    .join("");
}
