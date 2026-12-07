// Monthly summary e-mail for the shop owner (built by reportService).
import { buildEmailShell, escapeHtml, formatMoney } from "../emailService.js";

const BOX_STYLE =
  "margin-top:22px;padding:22px;border:1px solid #bae6fd;border-radius:20px;background:#ffffff";
const H2_STYLE = "margin:0 0 14px;font-size:18px;color:#0c4a6e";
const CELL = "padding:10px 12px;font-size:14px;color:#334155;border-top:1px solid #e0f2fe";
const HEAD = "padding:10px 12px;font-size:12px;text-transform:uppercase;letter-spacing:0.06em;color:#64748b";
const NOTE_STYLE = "margin:10px 0 0;font-size:13px;line-height:1.6;color:#64748b";

const numberFormat = new Intl.NumberFormat("tr-TR");

export function formatCount(value) {
  return numberFormat.format(Math.round(Number(value) || 0));
}

/**
 * Change against the previous month as text: "+%12", "-%5", "değişmedi",
 * or "" when there is nothing to compare with.
 */
export function formatChange(current, previous) {
  const cur = Number(current) || 0;
  const prev = Number(previous) || 0;
  if (prev <= 0) return cur > 0 ? "önceki ay yoktu" : "";
  const pct = Math.round(((cur - prev) / prev) * 100);
  if (pct === 0) return "değişmedi";
  return pct > 0 ? `+%${pct}` : `-%${Math.abs(pct)}`;
}

function metricRow(label, value, change) {
  return `
    <tr>
      <td style="${CELL}">${escapeHtml(label)}</td>
      <td align="right" style="${CELL};font-weight:700;color:#0c4a6e">${escapeHtml(value)}</td>
      <td align="right" style="${CELL};color:#64748b">${escapeHtml(change || "")}</td>
    </tr>`;
}

function table(headers, rows) {
  return `
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse">
      <tr>${headers
        .map(([text, align]) => `<th align="${align || "left"}" style="${HEAD}">${escapeHtml(text)}</th>`)
        .join("")}</tr>
      ${rows}
    </table>`;
}

function section(title, inner) {
  return `<div style="${BOX_STYLE}"><h2 style="${H2_STYLE}">${escapeHtml(title)}</h2>${inner}</div>`;
}

function emptyNote(text) {
  return `<p style="${NOTE_STYLE}">${escapeHtml(text)}</p>`;
}

/**
 * @param {object} report reportService.buildMonthlyReportData() result
 * @returns {{subject:string, html:string, text:string}}
 */
export function buildMonthlyReportEmail(report) {
  const { periodLabel, previousLabel, sales, previousSales, customers, visits, previousVisits } = report;
  const topProducts = report.topProducts || [];
  const topPages = report.topProductPages || [];
  const searchConsole = report.searchConsole || null;

  const subject = `CepLife ${periodLabel} aylık raporu`;

  const summary = section(
    "Özet",
    `${table(
      [["", "left"], [periodLabel, "right"], [`${previousLabel} ile kıyas`, "right"]],
      [
        metricRow("Ödenen sipariş", formatCount(sales.orders), formatChange(sales.orders, previousSales.orders)),
        metricRow("Ciro", formatMoney(sales.revenue), formatChange(sales.revenue, previousSales.revenue)),
        metricRow("Ortalama sepet", formatMoney(sales.averageOrder), formatChange(sales.averageOrder, previousSales.averageOrder)),
        metricRow("Yeni üye", formatCount(customers.newUsers), formatChange(customers.newUsers, customers.previousNewUsers)),
        metricRow(
          "İlk kez alışveriş yapan müşteri",
          formatCount(customers.firstTimeBuyers || 0),
          formatChange(customers.firstTimeBuyers || 0, customers.previousFirstTimeBuyers || 0)
        ),
        metricRow("Site ziyareti", formatCount(visits.sessions), formatChange(visits.sessions, previousVisits.sessions)),
        metricRow("Tekil ziyaretçi", formatCount(visits.visitors), formatChange(visits.visitors, previousVisits.visitors)),
      ].join("")
    )}
    <p style="${NOTE_STYLE}">Ciro; ödemesi alınmış, iptal edilmemiş siparişlerin kargo dahil toplamıdır. 5 TL altındaki deneme siparişleri sayılmaz.</p>`
  );

  const productsHtml = section(
    "En çok satan ürünler",
    topProducts.length
      ? table(
          [["Ürün", "left"], ["Adet", "right"], ["Tutar", "right"]],
          topProducts
            .map(
              (p) => `
          <tr>
            <td style="${CELL}">${escapeHtml(p.name)}</td>
            <td align="right" style="${CELL}">${escapeHtml(formatCount(p.quantity))}</td>
            <td align="right" style="${CELL}">${escapeHtml(formatMoney(p.revenue))}</td>
          </tr>`
            )
            .join("")
        )
      : emptyNote("Bu ay satış yok.")
  );

  const pagesHtml = section(
    "En çok görüntülenen ürünler",
    topPages.length
      ? table(
          [["Ürün sayfası", "left"], ["Görüntülenme", "right"]],
          topPages
            .map(
              (p) => `
          <tr>
            <td style="${CELL}">${escapeHtml(p.name || p.path)}</td>
            <td align="right" style="${CELL}">${escapeHtml(formatCount(p.views))}</td>
          </tr>`
            )
            .join("")
        )
      : emptyNote("Bu ay ürün sayfası görüntülenmesi kaydedilmedi.")
  );

  const searchHtml = searchConsole
    ? section(
        "Google arama görünürlüğü",
        table(
          [["", "left"], [periodLabel, "right"]],
          [
            metricRow("Google'da gösterim", formatCount(searchConsole.impressions), ""),
            metricRow("Google'dan tıklama", formatCount(searchConsole.clicks), ""),
            searchConsole.averagePosition != null
              ? metricRow("Ortalama sıra", String(Number(searchConsole.averagePosition).toFixed(1)), "")
              : "",
          ].join("")
        )
      )
    : "";

  const html = buildEmailShell({
    preheader: `${periodLabel}: ${formatCount(sales.orders)} sipariş, ${formatMoney(sales.revenue)} ciro`,
    heading: `${periodLabel} raporu`,
    intro: "Geçen ayın satış ve ziyaret özeti aşağıdadır.",
    bodyHtml: `${summary}${productsHtml}${pagesHtml}${searchHtml}`,
    badgeLabel: "CepLife Aylık Rapor",
    footerNote: "Bu rapor her ayın ilk günü otomatik olarak gönderilir.",
  });

  const text = [
    `CepLife ${periodLabel} raporu`,
    "",
    `Ödenen sipariş: ${formatCount(sales.orders)} (${previousLabel}: ${formatCount(previousSales.orders)})`,
    `Ciro: ${formatMoney(sales.revenue)} (${previousLabel}: ${formatMoney(previousSales.revenue)})`,
    `Yeni üye: ${formatCount(customers.newUsers)}`,
    `İlk kez alışveriş yapan müşteri (üye ve misafir): ${formatCount(customers.firstTimeBuyers || 0)}`,
    `Site ziyareti: ${formatCount(visits.sessions)}, tekil ziyaretçi: ${formatCount(visits.visitors)}`,
    "",
    "En çok satan ürünler:",
    ...(topProducts.length
      ? topProducts.map((p, i) => `${i + 1}. ${p.name}: ${formatCount(p.quantity)} adet`)
      : ["Bu ay satış yok."]),
    "",
    "En çok görüntülenen ürünler:",
    ...(topPages.length
      ? topPages.map((p, i) => `${i + 1}. ${p.name || p.path}: ${formatCount(p.views)}`)
      : ["Kayıt yok."]),
    ...(searchConsole
      ? [
          "",
          "Google arama görünürlüğü:",
          `Gösterim: ${formatCount(searchConsole.impressions)}, tıklama: ${formatCount(searchConsole.clicks)}`,
        ]
      : []),
  ].join("\n");

  return { subject, html, text };
}
