// "Order received" e-mails: the customer confirmation (with the legal
// documents attached) and the new-order notice for the shop inbox.
import {
  OFFICIAL_PHONE,
  OFFICIAL_SUPPORT_EMAIL,
} from "../../../config/siteContact.js";
import {
  buildEmailShell,
  escapeHtml,
  formatDate,
  formatMoney,
  getMailConfig,
  sendEmail,
} from "../emailService.js";
import { BRAND_BORDER, BRAND_COLOR, BRAND_SURFACE } from "./brand.js";
import { buildOrderLegalAttachments } from "./orderContract.js";
import {
  formatOrderItemsHtml,
  formatOrderItemsText,
  formatPricingTableHtml,
  getCampaignRows,
  getOrderAddress,
  getOrderCustomerEmail,
  getOrderCustomerName,
  getOrderStatusLabel,
} from "./orderSummary.js";

export async function sendOrderCustomerEmail({ order, user }) {
  const customerEmail = getOrderCustomerEmail(order, user);
  if (!customerEmail) return { ok: false, skipped: true };

  const customerName = getOrderCustomerName(order, user);

  const orderAddress = getOrderAddress(order);
  const campaignRows = getCampaignRows(order);
  const couponCode = String(order?.coupon?.code || "").trim();
  const note = String(order?.note || "").trim();
  const orderStatus = getOrderStatusLabel(order);
  const subject = `Siparişiniz alındı: ${order?.orderNumber || "CepLife"}`;

  const bodyHtml = `
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin-top:22px">
      <tr>
        <td style="padding:0 0 16px">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
            <tr>
              <td style="padding:0 6px 12px 0" width="50%">
                <div style="padding:18px;border:1px solid ${BRAND_BORDER};border-radius:18px;background:${BRAND_SURFACE}">
                  <div style="font-size:12px;color:#64748b;text-transform:uppercase;letter-spacing:0.08em">Sipariş numarası</div>
                  <div style="margin-top:8px;font-size:18px;font-weight:700;color:${BRAND_COLOR}">${escapeHtml(
                    order?.orderNumber || ""
                  )}</div>
                </div>
              </td>
              <td style="padding:0 0 12px 6px" width="50%">
                <div style="padding:18px;border:1px solid ${BRAND_BORDER};border-radius:18px;background:${BRAND_SURFACE}">
                  <div style="font-size:12px;color:#64748b;text-transform:uppercase;letter-spacing:0.08em">Sipariş durumu</div>
                  <div style="margin-top:8px;font-size:18px;font-weight:700;color:${BRAND_COLOR}">${escapeHtml(
                    orderStatus
                  )}</div>
                </div>
              </td>
            </tr>
          </table>
        </td>
      </tr>
      <tr>
        <td>
          <div style="padding:22px;border:1px solid ${BRAND_BORDER};border-radius:20px;background:#ffffff">
            <h2 style="margin:0 0 14px;font-size:18px;color:${BRAND_COLOR}">Sipariş özeti</h2>
            <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;border:1px solid #e0f2fe;border-radius:16px;overflow:hidden">
              <thead>
                <tr style="background:${BRAND_SURFACE}">
                  <th align="left" style="padding:14px 16px;font-size:12px;text-transform:uppercase;letter-spacing:0.08em;color:#64748b">Ürün</th>
                  <th align="center" style="padding:14px 16px;font-size:12px;text-transform:uppercase;letter-spacing:0.08em;color:#64748b">Adet</th>
                  <th align="right" style="padding:14px 16px;font-size:12px;text-transform:uppercase;letter-spacing:0.08em;color:#64748b">Birim</th>
                  <th align="right" style="padding:14px 16px;font-size:12px;text-transform:uppercase;letter-spacing:0.08em;color:#64748b">Tutar</th>
                </tr>
              </thead>
              <tbody>
                ${formatOrderItemsHtml(order?.items)}
              </tbody>
            </table>

            <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin-top:18px">
              ${formatPricingTableHtml(order)}
            </table>

            ${
              couponCode || campaignRows.length
                ? `
                  <div style="margin-top:18px;padding:16px;border-radius:16px;background:${BRAND_SURFACE};border:1px solid ${BRAND_BORDER}">
                    <div style="font-size:13px;font-weight:700;color:${BRAND_COLOR};margin-bottom:8px">Kampanya ve indirim bilgisi</div>
                    ${
                      couponCode
                        ? `<div style="font-size:14px;color:#334155">Kullanılan kupon: <strong>${escapeHtml(
                            couponCode
                          )}</strong></div>`
                        : ""
                    }
                    ${
                      campaignRows.length
                        ? `<div style="margin-top:6px;font-size:14px;color:#334155">${campaignRows
                            .map(
                              (row) =>
                                `${escapeHtml(row.label)}: <strong>-${escapeHtml(
                                  formatMoney(Math.abs(row.amount))
                                )}</strong>`
                            )
                            .join("<br />")}</div>`
                        : ""
                    }
                  </div>
                `
                : ""
            }

            ${
              note
                ? `
                  <div style="margin-top:18px;padding:16px;border-radius:16px;background:#f8fbff;border:1px dashed ${BRAND_BORDER}">
                    <div style="font-size:13px;font-weight:700;color:${BRAND_COLOR};margin-bottom:8px">Sipariş notunuz</div>
                    <div style="font-size:14px;line-height:1.7;color:#334155">${escapeHtml(
                      note
                    )}</div>
                  </div>
                `
                : ""
            }
          </div>
        </td>
      </tr>
      <tr>
        <td style="padding-top:18px">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
            <tr>
              <td style="padding:0 6px 12px 0" width="50%">
                <div style="padding:18px;border:1px solid ${BRAND_BORDER};border-radius:18px;background:${BRAND_SURFACE};height:100%">
                  <div style="font-size:13px;font-weight:700;color:${BRAND_COLOR};margin-bottom:8px">Teslimat bilgisi</div>
                  <div style="font-size:14px;line-height:1.7;color:#334155">${escapeHtml(
                    customerName
                  )}</div>
                  <div style="font-size:14px;line-height:1.7;color:#334155">${escapeHtml(
                    orderAddress || "-"
                  )}</div>
                </div>
              </td>
              <td style="padding:0 0 12px 6px" width="50%">
                <div style="padding:18px;border:1px solid ${BRAND_BORDER};border-radius:18px;background:${BRAND_SURFACE};height:100%">
                  <div style="font-size:13px;font-weight:700;color:${BRAND_COLOR};margin-bottom:8px">İletişim ve destek</div>
                  <div style="font-size:14px;line-height:1.7;color:#334155">Sipariş tarihi: ${escapeHtml(
                    formatDate(order?.createdAt || new Date())
                  )}</div>
                  <div style="font-size:14px;line-height:1.7;color:#334155">E-posta: <a href="mailto:${escapeHtml(
                    OFFICIAL_SUPPORT_EMAIL
                  )}" style="color:${BRAND_COLOR};text-decoration:none">${escapeHtml(
                    OFFICIAL_SUPPORT_EMAIL
                  )}</a></div>
                  <div style="font-size:14px;line-height:1.7;color:#334155">Telefon: ${escapeHtml(
                    OFFICIAL_PHONE
                  )}</div>
                </div>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  `;

  const attachments = buildOrderLegalAttachments(order);
  const legalNote = attachments.length
    ? "Ön Bilgilendirme Formu ve Mesafeli Satış Sözleşmesi bu e-postanın ekinde yer almaktadır; lütfen saklayınız."
    : "";

  const html = buildEmailShell({
    preheader: `${order?.orderNumber || ""} numaralı siparişiniz başarıyla alındı.`,
    heading: "Siparişiniz başarıyla alındı",
    intro:
      "Siparişinizi teslim aldık. Hazırlık ve sevkiyat sürecinde önemli güncellemeleri sizinle paylaşacağız.",
    bodyHtml: legalNote
      ? `${bodyHtml}
    <div style="margin-top:22px;padding:16px;border:1px solid #bae6fd;border-radius:16px;background:${BRAND_SURFACE}">
      <div style="font-size:13px;font-weight:700;color:${BRAND_COLOR};margin-bottom:6px">Sözleşme belgeleriniz</div>
      <div style="font-size:14px;line-height:1.7;color:#334155">${escapeHtml(legalNote)}</div>
    </div>`
      : bodyHtml,
    footerNote: `Bu e-posta otomatik olarak oluşturulmuştur. Siparişinizle ilgili desteğe ihtiyaç duyarsanız bize resmi iletişim kanallarımızdan ulaşabilirsiniz.`,
  });

  const text = [
    `Merhaba ${customerName},`,
    "",
    `${order?.orderNumber || ""} numaralı siparişiniz başarıyla alındı.`,
    `Durum: ${orderStatus}`,
    `Sipariş tarihi: ${formatDate(order?.createdAt || new Date())}`,
    "",
    "Ürünler:",
    formatOrderItemsText(order?.items),
    "",
    "Özet:",
    `Ara toplam: ${formatMoney(order?.subtotal)}`,
    `${order?.shippingName || "Kargo"}: ${formatMoney(order?.shipping)}`,
    ...getCampaignRows(order).map(
      (row) => `${row.label}: -${formatMoney(Math.abs(row.amount))}`
    ),
    `Genel toplam: ${formatMoney(order?.total)}`,
    couponCode ? `Kullanılan kupon: ${couponCode}` : "",
    note ? `Sipariş notu: ${note}` : "",
    "",
    `Teslimat adresi: ${orderAddress || "-"}`,
    `Destek: ${OFFICIAL_SUPPORT_EMAIL}`,
    `Telefon: ${OFFICIAL_PHONE}`,
    legalNote ? `\n${legalNote}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  return sendEmail({
    to: customerEmail,
    subject,
    html,
    text,
    attachments,
  });
}

export async function sendOrderAdminEmail({ order, user }) {
  const { adminInbox } = getMailConfig();
  if (!adminInbox) return { ok: false, skipped: true };

  const customerName = getOrderCustomerName(order, user, "Müşteri");
  const customerEmail = getOrderCustomerEmail(order, user);
  const customerPhone = String(
    order?.customer?.phone || order?.address?.phone || user?.phone || ""
  ).trim();
  const note = String(order?.note || "").trim();
  const couponCode = String(order?.coupon?.code || "").trim();
  const orderAddress = getOrderAddress(order);

  const bodyHtml = `
    <div style="margin-top:22px;padding:22px;border:1px solid ${BRAND_BORDER};border-radius:20px;background:#ffffff">
      <h2 style="margin:0 0 14px;font-size:18px;color:${BRAND_COLOR}">Yeni sipariş detayları</h2>
      <div style="font-size:14px;line-height:1.8;color:#334155">
        <div><strong>Sipariş No:</strong> ${escapeHtml(order?.orderNumber || "")}</div>
        <div><strong>Müşteri:</strong> ${escapeHtml(customerName)}</div>
        <div><strong>E-posta:</strong> ${escapeHtml(customerEmail || "-")}</div>
        <div><strong>Telefon:</strong> ${escapeHtml(customerPhone || "-")}</div>
        <div><strong>Toplam:</strong> ${escapeHtml(formatMoney(order?.total))}</div>
        <div><strong>Adres:</strong> ${escapeHtml(orderAddress || "-")}</div>
        ${
          couponCode
            ? `<div><strong>Kupon:</strong> ${escapeHtml(couponCode)}</div>`
            : ""
        }
        ${
          note
            ? `<div style="margin-top:10px"><strong>Sipariş notu:</strong><br />${escapeHtml(
                note
              )}</div>`
            : ""
        }
      </div>
      <div style="margin-top:18px">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;border:1px solid #e0f2fe;border-radius:16px;overflow:hidden">
          <thead>
            <tr style="background:${BRAND_SURFACE}">
              <th align="left" style="padding:14px 16px;font-size:12px;text-transform:uppercase;letter-spacing:0.08em;color:#64748b">Ürün</th>
              <th align="center" style="padding:14px 16px;font-size:12px;text-transform:uppercase;letter-spacing:0.08em;color:#64748b">Adet</th>
              <th align="right" style="padding:14px 16px;font-size:12px;text-transform:uppercase;letter-spacing:0.08em;color:#64748b">Tutar</th>
            </tr>
          </thead>
          <tbody>
            ${(order?.items || [])
              .map((item) => {
                const variantParts = [
                  item?.variant?.color,
                  item?.variant?.size,
                  item?.variant?.attribute,
                ].filter(Boolean);
                return `
                  <tr>
                    <td style="padding:14px 16px;border-bottom:1px solid #e0f2fe">
                      <strong>${escapeHtml(item?.name || "Ürün")}</strong>
                      ${
                        variantParts.length
                          ? `<div style="margin-top:4px;font-size:12px;color:#64748b">${escapeHtml(
                              variantParts.join(" / ")
                            )}</div>`
                          : ""
                      }
                    </td>
                    <td style="padding:14px 16px;border-bottom:1px solid #e0f2fe;text-align:center">${escapeHtml(
                      item?.qty || 1
                    )}</td>
                    <td style="padding:14px 16px;border-bottom:1px solid #e0f2fe;text-align:right">${escapeHtml(
                      formatMoney(Number(item?.unitPrice || 0) * Number(item?.qty || 1))
                    )}</td>
                  </tr>
                `;
              })
              .join("")}
          </tbody>
        </table>
      </div>
    </div>
  `;

  const html = buildEmailShell({
    preheader: `${order?.orderNumber || ""} numaralı yeni sipariş oluşturuldu.`,
    heading: "Yeni sipariş geldi",
    intro: "Müşteri siparişi başarıyla oluşturdu. Aşağıda siparişin kurumsal özetini bulabilirsiniz.",
    bodyHtml,
    footerNote:
      "Bu bildirim CepLife sipariş sistemi tarafından otomatik gönderilmiştir.",
  });

  const text = [
    "Yeni sipariş geldi",
    `Sipariş No: ${order?.orderNumber || ""}`,
    `Müşteri: ${customerName}`,
    `E-posta: ${customerEmail || "-"}`,
    `Telefon: ${customerPhone || "-"}`,
    `Toplam: ${formatMoney(order?.total)}`,
    `Adres: ${orderAddress || "-"}`,
    couponCode ? `Kupon: ${couponCode}` : "",
    note ? `Sipariş notu: ${note}` : "",
    "",
    "Ürünler:",
    formatOrderItemsText(order?.items),
  ]
    .filter(Boolean)
    .join("\n");

  return sendEmail({
    to: adminInbox,
    subject: `Yeni sipariş geldi: ${order?.orderNumber || ""}`,
    html,
    text,
    replyTo: customerEmail || undefined,
  });
}
