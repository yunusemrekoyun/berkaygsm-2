// Short customer e-mails for order status changes after the order is placed:
// tracking number arrived, delivered, cancelled. (The "shipped" e-mail with the
// full order summary is sendOrderShippedEmail in orderShipped.js.)
import {
  buildEmailShell,
  escapeHtml,
  formatMoney,
  getPublicSiteUrl,
  sendEmail,
} from "../emailService.js";
import { OFFICIAL_PHONE, OFFICIAL_SUPPORT_EMAIL } from "../../../config/siteContact.js";

const BOX_STYLE =
  "margin-top:22px;padding:22px;border:1px solid #bae6fd;border-radius:20px;background:#ffffff";
const ROW_STYLE = "font-size:14px;line-height:1.8;color:#334155";
const LINK_STYLE = "color:#0c4a6e;font-weight:700";
const MNG_SITE_URL = "https://www.mngkargo.com.tr";

export function getCustomerEmail(order, user = null) {
  const populatedUser = order?.user && typeof order.user === "object" ? order.user : null;
  return String(
    user?.email ||
      order?.customer?.email ||
      populatedUser?.email ||
      order?.payment?.payer?.email ||
      ""
  ).trim();
}

function getCustomerName(order, user = null) {
  const populatedUser = order?.user && typeof order.user === "object" ? order.user : null;
  const account = user || populatedUser;
  return (
    String(order?.customer?.fullName || order?.address?.fullName || "").trim() ||
    `${account?.firstName || ""} ${account?.lastName || ""}`.trim() ||
    "Müşterimiz"
  );
}

function isSafeHttpUrl(value) {
  try {
    const url = new URL(String(value || ""));
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

function footerNote() {
  return `Sorularınız için ${escapeHtml(OFFICIAL_SUPPORT_EMAIL)} adresine yazabilir veya ${escapeHtml(
    OFFICIAL_PHONE
  )} numarasından bize ulaşabilirsiniz.`;
}

/**
 * Tracking block shared by the "shipped" and "tracking number" e-mails.
 * Returns { html, text } — both empty when there is no tracking number yet.
 */
export function buildTrackingBlock({ barcode, trackingUrl } = {}) {
  const code = String(barcode || "").trim();
  if (!code) return { html: "", text: "" };
  const link = isSafeHttpUrl(trackingUrl) ? trackingUrl : "";
  const linkHtml = link
    ? `<div style="margin-top:8px"><a href="${escapeHtml(link)}" style="${LINK_STYLE}">Kargonuzu takip edin</a></div>`
    : `<div style="margin-top:8px">Takip numaranızla <a href="${MNG_SITE_URL}" style="${LINK_STYLE}">MNG Kargo</a> sitesinden veya uygulamasından sorgulama yapabilirsiniz.</div>`;
  const html = `
    <div style="${BOX_STYLE}">
      <div style="${ROW_STYLE}">
        <div><strong>Kargo firması:</strong> MNG Kargo</div>
        <div><strong>Takip numarası:</strong> ${escapeHtml(code)}</div>
        ${linkHtml}
      </div>
    </div>
  `;
  const text = [
    "Kargo firması: MNG Kargo",
    `Takip numarası: ${code}`,
    link ? `Takip linki: ${link}` : `Sorgulama: ${MNG_SITE_URL}`,
  ].join("\n");
  return { html, text };
}

export function buildTrackingNumberEmail({ order, user = null, barcode, trackingUrl }) {
  const name = getCustomerName(order, user);
  const orderNumber = order?.orderNumber || "";
  const tracking = buildTrackingBlock({ barcode, trackingUrl });
  const subject = `Kargo takip numaranız: ${orderNumber}`;
  const html = buildEmailShell({
    preheader: `${orderNumber} numaralı siparişinizin kargo takip numarası hazır.`,
    heading: "Kargo takip numaranız",
    intro: `Merhaba ${name}, ${orderNumber} numaralı siparişiniz MNG Kargo tarafından teslim alındı.`,
    bodyHtml: tracking.html,
    footerNote: footerNote(),
  });
  const text = [
    `Merhaba ${name},`,
    "",
    `${orderNumber} numaralı siparişiniz MNG Kargo tarafından teslim alındı.`,
    "",
    tracking.text,
  ].join("\n");
  return { subject, html, text };
}

/**
 * @param {Array<{name: string, url: string}>} reviewLinks product pages to review
 */
export function buildOrderDeliveredEmail({ order, user = null, reviewLinks = [] }) {
  const name = getCustomerName(order, user);
  const orderNumber = order?.orderNumber || "";
  const links = (Array.isArray(reviewLinks) ? reviewLinks : [])
    .filter((link) => link?.name && isSafeHttpUrl(link.url))
    .slice(0, 5);

  const reviewHtml = links.length
    ? `
      <p style="margin:0 0 8px;${ROW_STYLE}">Ürünleri beğendiyseniz kısa bir yorum yazarak diğer müşterilerimize yardımcı olabilirsiniz:</p>
      <ul style="margin:0;padding-left:18px;${ROW_STYLE}">
        ${links
          .map(
            (link) =>
              `<li><a href="${escapeHtml(link.url)}" style="${LINK_STYLE}">${escapeHtml(link.name)}</a></li>`
          )
          .join("")}
      </ul>`
    : "";

  const bodyHtml = `
    <div style="${BOX_STYLE}">
      <p style="margin:0 0 12px;${ROW_STYLE}">Bizi tercih ettiğiniz için teşekkür ederiz.</p>
      ${reviewHtml}
    </div>
  `;
  const subject = `Siparişiniz teslim edildi: ${orderNumber}`;
  const html = buildEmailShell({
    preheader: `${orderNumber} numaralı siparişiniz teslim edildi.`,
    heading: "Siparişiniz teslim edildi",
    intro: `Merhaba ${name}, ${orderNumber} numaralı siparişiniz MNG Kargo kayıtlarına göre teslim edildi.`,
    bodyHtml,
    footerNote: `Siparişinizi teslim almadıysanız lütfen bize bildirin. ${footerNote()}`,
  });
  const text = [
    `Merhaba ${name},`,
    "",
    `${orderNumber} numaralı siparişiniz MNG Kargo kayıtlarına göre teslim edildi.`,
    "Bizi tercih ettiğiniz için teşekkür ederiz.",
    ...(links.length
      ? ["", "Ürünleri değerlendirmek isterseniz:", ...links.map((link) => `- ${link.name}: ${link.url}`)]
      : []),
    "",
    "Siparişinizi teslim almadıysanız lütfen bize bildirin.",
    `Destek: ${OFFICIAL_SUPPORT_EMAIL} · ${OFFICIAL_PHONE}`,
  ].join("\n");
  return { subject, html, text };
}

export function buildOrderCancelledEmail({ order, user = null }) {
  const name = getCustomerName(order, user);
  const orderNumber = order?.orderNumber || "";
  const paid = String(order?.payment?.status || "").toLowerCase() === "success";
  const amount = formatMoney(order?.payment?.amount || order?.total || 0);
  const refundLine = paid
    ? `Ödediğiniz ${amount} tutarın iadesi, ödemeyi yaptığınız kart veya hesaba ödeme kuruluşu aracılığıyla yapılır. İadenin hesabınıza yansıması bankanıza bağlı olarak birkaç iş günü sürebilir.`
    : "Bu sipariş için sizden bir ödeme alınmadı.";

  const bodyHtml = `
    <div style="${BOX_STYLE}">
      <p style="margin:0 0 12px;${ROW_STYLE}">${escapeHtml(refundLine)}</p>
      <p style="margin:0;${ROW_STYLE}">
        Siparişlerinizi <a href="${escapeHtml(getPublicSiteUrl())}" style="${LINK_STYLE}">CepLife</a>
        üzerinden takip edebilirsiniz.
      </p>
    </div>
  `;
  const subject = `Siparişiniz iptal edildi: ${orderNumber}`;
  const html = buildEmailShell({
    preheader: `${orderNumber} numaralı siparişiniz iptal edildi.`,
    heading: "Siparişiniz iptal edildi",
    intro: `Merhaba ${name}, ${orderNumber} numaralı siparişiniz iptal edildi.`,
    bodyHtml,
    footerNote: `İptal hakkında sorunuz varsa bize yazabilirsiniz. ${footerNote()}`,
  });
  const text = [
    `Merhaba ${name},`,
    "",
    `${orderNumber} numaralı siparişiniz iptal edildi.`,
    refundLine,
    "",
    `Destek: ${OFFICIAL_SUPPORT_EMAIL} · ${OFFICIAL_PHONE}`,
  ].join("\n");
  return { subject, html, text };
}

async function sendToCustomer(order, user, built) {
  const to = getCustomerEmail(order, user);
  if (!to) return { ok: false, skipped: true };
  return sendEmail({ to, ...built });
}

export function sendTrackingNumberEmail({ order, user = null, barcode, trackingUrl }) {
  return sendToCustomer(order, user, buildTrackingNumberEmail({ order, user, barcode, trackingUrl }));
}

export function sendOrderDeliveredEmail({ order, user = null, reviewLinks = [] }) {
  return sendToCustomer(order, user, buildOrderDeliveredEmail({ order, user, reviewLinks }));
}

export function sendOrderCancelledEmail({ order, user = null }) {
  return sendToCustomer(order, user, buildOrderCancelledEmail({ order, user }));
}
