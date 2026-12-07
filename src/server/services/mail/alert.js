import { buildEmailShell, escapeHtml } from "../emailService.js";

// Operational alert e-mail for the developer (ALERT_EMAIL). Plain and short:
// it is read on a phone when something is wrong.

export const ALERT_LEVEL_LABELS = Object.freeze({
  critical: "KRİTİK",
  error: "HATA",
  warning: "UYARI",
  info: "BİLGİ",
});

const MAX_DETAILS_LENGTH = 6000;

export function alertLevelLabel(level) {
  return ALERT_LEVEL_LABELS[level] || ALERT_LEVEL_LABELS.error;
}

export function formatAlertDetails(details) {
  if (details == null || details === "") return "";
  let text;
  if (typeof details === "string") {
    text = details;
  } else {
    try {
      text = JSON.stringify(details, null, 2);
    } catch {
      text = String(details);
    }
  }
  return text.length > MAX_DETAILS_LENGTH ? `${text.slice(0, MAX_DETAILS_LENGTH)}…` : text;
}

function formatTime(now) {
  try {
    return new Intl.DateTimeFormat("tr-TR", {
      dateStyle: "medium",
      timeStyle: "medium",
      timeZone: "Europe/Istanbul",
    }).format(new Date(now));
  } catch {
    return new Date(now).toISOString();
  }
}

export function buildAlertEmail({
  level = "error",
  title = "",
  details = null,
  environment = "",
  suppressed = 0,
  now = Date.now(),
} = {}) {
  const label = alertLevelLabel(level);
  const envTag = environment ? ` [${environment}]` : "";
  const cleanTitle = String(title || "Sistem uyarısı").replace(/\s+/g, " ").trim().slice(0, 160);
  const subject = `[${label}]${envTag} CepLife: ${cleanTitle}`;
  const body = formatAlertDetails(details);
  const when = formatTime(now);
  const suppressedLine =
    suppressed > 0 ? `Son uyarıdan bu yana ${suppressed} benzer uyarı bastırıldı.` : "";

  const bodyHtml = `
    <div style="margin-top:22px;padding:18px;border:1px solid #e2e8f0;border-radius:16px;background:#ffffff">
      <div style="font-size:14px;line-height:1.7;color:#334155"><strong>Seviye:</strong> ${escapeHtml(label)}</div>
      <div style="font-size:14px;line-height:1.7;color:#334155"><strong>Zaman:</strong> ${escapeHtml(when)}</div>
      ${environment ? `<div style="font-size:14px;line-height:1.7;color:#334155"><strong>Ortam:</strong> ${escapeHtml(environment)}</div>` : ""}
      ${
        body
          ? `<pre style="margin:14px 0 0;padding:14px;border-radius:12px;background:#f8fafc;border:1px solid #e2e8f0;font-size:12px;line-height:1.6;color:#0f172a;white-space:pre-wrap;word-break:break-word">${escapeHtml(body)}</pre>`
          : ""
      }
      ${suppressedLine ? `<div style="margin-top:12px;font-size:13px;color:#64748b">${escapeHtml(suppressedLine)}</div>` : ""}
    </div>
  `;

  const html = buildEmailShell({
    preheader: cleanTitle,
    heading: cleanTitle,
    intro: "Sunucu tarafında dikkat isteyen bir olay kaydedildi.",
    bodyHtml,
    badgeLabel: "CepLife Sistem Uyarısı",
    footerNote: "Bu e-posta otomatik olarak gönderilmiştir.",
  });

  const text = [
    `${label}${envTag} CepLife`,
    cleanTitle,
    `Zaman: ${when}`,
    body ? `\n${body}` : "",
    suppressedLine ? `\n${suppressedLine}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  return { subject, html, text };
}
