import {
  LEGAL_DOCUMENT_KEYS,
  buildLegalDocument,
  legalContextFromOrder,
} from "../../legal/index.js";
import { logger } from "../../utils/logger.js";

// The filled pre-information form and distance sales contract, sent with the
// order confirmation so the customer keeps them on a durable medium. The
// version the customer accepted (order.legalConsent.version) is used.

function esc(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function renderBlock(block) {
  if (block.type === "text") return `<p>${esc(block.text)}</p>`;
  if (block.type === "list") {
    return `<ul>${block.items.map((item) => `<li>${esc(item)}</li>`).join("")}</ul>`;
  }
  if (block.type === "fields") {
    return `<table class="fields">${block.rows
      .map(([label, value]) => `<tr><th>${esc(label)}</th><td>${esc(value)}</td></tr>`)
      .join("")}</table>`;
  }
  if (block.type === "items") {
    const head = `<tr>${block.columns.map((c) => `<th>${esc(c)}</th>`).join("")}</tr>`;
    const rows = block.rows
      .map((row) => `<tr>${row.map((cell) => `<td>${esc(cell)}</td>`).join("")}</tr>`)
      .join("");
    const totals = block.totals
      .map(
        ([label, value]) =>
          `<tr class="total"><td colspan="${block.columns.length - 1}">${esc(label)}</td><td>${esc(value)}</td></tr>`
      )
      .join("");
    return `<table class="items">${head}${rows}${totals}</table>`;
  }
  return "";
}

export function legalDocumentToHtml(doc) {
  const sections = doc.sections
    .map((section) => `<h2>${esc(section.heading)}</h2>${section.blocks.map(renderBlock).join("")}`)
    .join("");
  return `<!doctype html>
<html lang="tr">
<head>
<meta charset="utf-8" />
<title>${esc(doc.title)}</title>
<style>
body{font-family:Arial,Helvetica,sans-serif;color:#0f172a;max-width:760px;margin:24px auto;padding:0 16px;line-height:1.6;font-size:14px}
h1{font-size:22px;margin:0 0 4px}h2{font-size:16px;margin:24px 0 8px}
.meta{color:#64748b;font-size:12px;margin-bottom:16px}
table{border-collapse:collapse;width:100%;margin:8px 0}
th,td{border:1px solid #e2e8f0;padding:6px 8px;text-align:left;vertical-align:top}
table.fields th{width:34%;background:#f8fafc;font-weight:600}
table.items th{background:#f8fafc}
tr.total td{font-weight:600}
</style>
</head>
<body>
<h1>${esc(doc.title)}</h1>
<div class="meta">Sürüm: ${esc(doc.version)}</div>
<p>${esc(doc.intro)}</p>
${sections}
</body>
</html>
`;
}

function safeOrderNumber(order) {
  return String(order?.orderNumber || "siparis").replace(/[^A-Za-z0-9_-]/g, "") || "siparis";
}

/**
 * E-mail attachments (nodemailer format) for an order. Never throws: a
 * template problem must not stop the confirmation e-mail.
 * @returns {Array<{filename:string, content:string, contentType:string}>}
 */
export function buildOrderLegalAttachments(order) {
  try {
    const ctx = legalContextFromOrder(order);
    const version = order?.legalConsent?.version || undefined;
    const suffix = safeOrderNumber(order);
    return [
      [LEGAL_DOCUMENT_KEYS.preInformation, "on-bilgilendirme-formu"],
      [LEGAL_DOCUMENT_KEYS.distanceSales, "mesafeli-satis-sozlesmesi"],
    ].map(([key, name]) => ({
      filename: `${name}-${suffix}.html`,
      content: legalDocumentToHtml(buildLegalDocument(key, ctx, { version })),
      contentType: "text/html; charset=utf-8",
    }));
  } catch (error) {
    logger.error(
      { err: error?.message || String(error), orderNumber: order?.orderNumber || null },
      "mail: legal attachments could not be built"
    );
    return [];
  }
}
