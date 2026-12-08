import { logger } from "../utils/logger.js";
import { isMailConfigured, sendEmail } from "./emailService.js";
import { buildAlertEmail, formatAlertDetails, alertLevelLabel } from "./mail/alert.js";

// Operational alerts for the developer. Never throws, never blocks a request:
// callers use `void notifyAlert(...)`.
//
// Transports:
// - e-mail to ALERT_EMAIL (comma separated list allowed) via the site's SMTP
//   account. This is the main channel.
// - Telegram, optional, only when TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID are set.
//
// A failing SMTP account cannot report itself through e-mail: sendEmail only
// logs "Mail send failed", and the host monitor (ops/monitor) watches the
// container logs for that line and alerts with its own mailer.

const DEDUPE_WINDOW_MS = 10 * 60 * 1000;
const HOURLY_WINDOW_MS = 60 * 60 * 1000;
const DAILY_WINDOW_MS = 24 * 60 * 60 * 1000;
const DEFAULT_MAX_PER_HOUR = 20;
// E-mail shares the shop's SMTP quota with order mails (plain Gmail allows
// about 500 a day), so it gets its own, much stricter budget.
const DEFAULT_MAX_EMAIL_PER_HOUR = 6;
const DEFAULT_MAX_EMAIL_PER_DAY = 40;
// Critical alerts (payment held for review, crashes, ...) must not be starved
// by a flood of ordinary ones, so they have their own daily budget.
const DEFAULT_MAX_CRITICAL_EMAIL_PER_DAY = 20;
const REQUEST_TIMEOUT_MS = 5000;
const MAX_TELEGRAM_LENGTH = 3500; // Telegram limit is 4096

const state =
  globalThis.__ceplifeAlertState ||
  (globalThis.__ceplifeAlertState = {
    lastSentByKey: new Map(),
    sentTimestamps: [],
    suppressedSinceLast: 0,
    bursts: new Map(),
    emailSentTimestamps: [],
    criticalEmailSentTimestamps: [],
    emailSkipped: 0,
  });
if (!state.bursts) state.bursts = new Map();
if (!state.emailSentTimestamps) state.emailSentTimestamps = [];
if (!state.criticalEmailSentTimestamps) state.criticalEmailSentTimestamps = [];
if (!Number.isFinite(state.emailSkipped)) state.emailSkipped = 0;

function positiveNumber(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function getConfig(env = process.env) {
  const alertEmail = String(env.ALERT_EMAIL || "").trim();
  const token = String(env.TELEGRAM_BOT_TOKEN || "").trim();
  const chatId = String(env.TELEGRAM_CHAT_ID || "").trim();
  return {
    alertEmail,
    telegram: token && chatId ? { token, chatId } : null,
    maxPerHour: positiveNumber(env.ALERT_MAX_PER_HOUR, DEFAULT_MAX_PER_HOUR),
    maxEmailPerHour: positiveNumber(env.ALERT_EMAIL_MAX_PER_HOUR, DEFAULT_MAX_EMAIL_PER_HOUR),
    maxEmailPerDay: positiveNumber(env.ALERT_EMAIL_MAX_PER_DAY, DEFAULT_MAX_EMAIL_PER_DAY),
    maxCriticalEmailPerDay: positiveNumber(
      env.ALERT_CRITICAL_EMAIL_MAX_PER_DAY,
      DEFAULT_MAX_CRITICAL_EMAIL_PER_DAY
    ),
    environment: String(env.APP_ENV_NAME || "").trim(),
  };
}

export function isAlertingEnabled(env = process.env) {
  const config = getConfig(env);
  return Boolean(config.alertEmail || config.telegram);
}

export function formatAlertText({ level = "error", title = "", details, environment = "" }) {
  const prefix = `[${alertLevelLabel(level)}]`;
  const env = environment ? ` [${environment}]` : "";
  const body = formatAlertDetails(details);
  const text = `${prefix}${env} CepLife\n${title}${body ? `\n\n${body}` : ""}`;
  return text.length > MAX_TELEGRAM_LENGTH ? `${text.slice(0, MAX_TELEGRAM_LENGTH)}…` : text;
}

/**
 * Returns true when an alert with this key may be sent now, and records it.
 * Same key: at most once per dedupe window (DEDUPE_WINDOW_MS unless the
 * caller gives a longer one). All keys: at most maxPerHour.
 */
export function shouldSendAlert(
  dedupeKey,
  { now = Date.now(), maxPerHour = DEFAULT_MAX_PER_HOUR, dedupeWindowMs = DEDUPE_WINDOW_MS } = {}
) {
  for (const [key, entry] of state.lastSentByKey) {
    if (now - entry.at >= entry.windowMs) state.lastSentByKey.delete(key);
  }
  state.sentTimestamps = state.sentTimestamps.filter((ts) => now - ts < HOURLY_WINDOW_MS);

  if (dedupeKey && state.lastSentByKey.has(dedupeKey)) {
    state.suppressedSinceLast += 1;
    return false;
  }
  if (state.sentTimestamps.length >= maxPerHour) {
    state.suppressedSinceLast += 1;
    return false;
  }

  if (dedupeKey) {
    const windowMs = Number(dedupeWindowMs) > 0 ? Number(dedupeWindowMs) : DEDUPE_WINDOW_MS;
    state.lastSentByKey.set(dedupeKey, { at: now, windowMs });
  }
  state.sentTimestamps.push(now);
  return true;
}

/**
 * Counts events per key in a sliding window. Returns true exactly when the
 * count reaches `threshold`; the window then starts over. Used for "N
 * disconnects within 10 minutes" style alerts.
 */
export function recordAlertBurst(key, { threshold = 3, windowMs = 10 * 60 * 1000, now = Date.now() } = {}) {
  const recent = (state.bursts.get(key) || []).filter((ts) => now - ts < windowMs);
  recent.push(now);
  if (recent.length >= threshold) {
    state.bursts.delete(key);
    return true;
  }
  state.bursts.set(key, recent);
  return false;
}

export function resetAlertState() {
  state.lastSentByKey.clear();
  state.sentTimestamps = [];
  state.suppressedSinceLast = 0;
  state.bursts.clear();
  state.emailSentTimestamps = [];
  state.criticalEmailSentTimestamps = [];
  state.emailSkipped = 0;
}

/**
 * Reserves one slot in the e-mail budget (per hour and per day). Returns
 * false when either limit is reached; the alert is then counted as skipped
 * and reported in the next e-mail that does go out. Critical alerts use a
 * separate daily budget so ordinary alerts can never use it up.
 */
function takeEmailBudget(config, now, level) {
  if (level === "critical") {
    state.criticalEmailSentTimestamps = state.criticalEmailSentTimestamps.filter(
      (ts) => now - ts < DAILY_WINDOW_MS
    );
    if (state.criticalEmailSentTimestamps.length >= config.maxCriticalEmailPerDay) return false;
    state.criticalEmailSentTimestamps.push(now);
    return true;
  }
  state.emailSentTimestamps = state.emailSentTimestamps.filter((ts) => now - ts < DAILY_WINDOW_MS);
  const lastHour = state.emailSentTimestamps.filter((ts) => now - ts < HOURLY_WINDOW_MS).length;
  if (lastHour >= config.maxEmailPerHour || state.emailSentTimestamps.length >= config.maxEmailPerDay) {
    return false;
  }
  state.emailSentTimestamps.push(now);
  return true;
}

async function sendViaEmail(config, alert, { sendEmailImpl, mailConfigured }) {
  if (!config.alertEmail || !mailConfigured) return false;
  const now = Number.isFinite(alert.now) ? alert.now : Date.now();
  if (!takeEmailBudget(config, now, alert.level)) {
    state.emailSkipped += 1 + (alert.suppressed || 0);
    logger.warn({ alertTitle: alert.title }, "alert: e-mail budget reached, alert not mailed");
    return false;
  }
  const suppressed = (alert.suppressed || 0) + state.emailSkipped;
  state.emailSkipped = 0;
  const mail = buildAlertEmail({ ...alert, suppressed, environment: config.environment });
  const result = await sendEmailImpl({ to: config.alertEmail, ...mail });
  return Boolean(result?.ok);
}

async function sendViaTelegram(config, alert, { fetchImpl }) {
  if (!config.telegram || typeof fetchImpl !== "function") return false;
  let text = formatAlertText({ ...alert, environment: config.environment });
  if (alert.suppressed > 0) text += `\n\n(${alert.suppressed} benzer uyarı bastırıldı)`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetchImpl(
      `https://api.telegram.org/bot${config.telegram.token}/sendMessage`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: config.telegram.chatId,
          text,
          disable_web_page_preview: true,
        }),
        signal: controller.signal,
      }
    );
    if (!response?.ok) {
      logger.warn({ status: response?.status }, "alert: telegram rejected message");
      return false;
    }
    return true;
  } catch (error) {
    // Never log the URL: it contains the bot token.
    logger.warn({ errName: error?.name, errMessage: error?.message }, "alert: telegram send failed");
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Sends an operational alert. Fire-and-forget safe: resolves to true when at
 * least one transport delivered it, false when disabled, deduped, rate
 * limited or failed. Never throws.
 */
export async function notifyAlert(
  { level = "error", title = "", details = null, dedupeKey = "", dedupeWindowMs = DEDUPE_WINDOW_MS } = {},
  {
    env = process.env,
    fetchImpl = globalThis.fetch,
    sendEmailImpl = sendEmail,
    mailConfigured = isMailConfigured(),
    now = Date.now(),
  } = {}
) {
  try {
    const config = getConfig(env);
    if (!config.alertEmail && !config.telegram) return false;

    const key = dedupeKey || `${level}:${title}`;
    if (!shouldSendAlert(key, { now, maxPerHour: config.maxPerHour, dedupeWindowMs })) return false;

    const suppressed = state.suppressedSinceLast;
    state.suppressedSinceLast = 0;
    const alert = { level, title, details, suppressed, now };

    const results = await Promise.allSettled([
      sendViaEmail(config, alert, { sendEmailImpl, mailConfigured }),
      sendViaTelegram(config, alert, { fetchImpl }),
    ]);
    const delivered = results.some((r) => r.status === "fulfilled" && r.value === true);
    if (!delivered) {
      logger.warn({ alertTitle: title, alertLevel: level }, "alert: not delivered by any transport");
    }
    return delivered;
  } catch (error) {
    logger.warn({ errName: error?.name, errMessage: error?.message }, "alert: send failed");
    return false;
  }
}

/**
 * Alert for a failed call to an outside service (MNG Kargo, SMS, ...).
 * One alert per service+action per dedupe window.
 *
 * @param {{service:string, action:string, error?:unknown, context?:object, level?:string}} input
 */
export function notifyIntegrationFailure(
  { service, action, error = null, context = null, level = "error" } = {},
  deps = undefined
) {
  const errText = error ? error?.message || String(error) : null;
  return notifyAlert(
    {
      level,
      title: `${service || "Servis"} hatası: ${action || "işlem başarısız"}`,
      details: { ...(context || {}), error: errText },
      dedupeKey: `integration:${service}:${action}`,
    },
    deps
  );
}
