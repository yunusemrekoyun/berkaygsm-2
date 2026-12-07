import { logger } from "../utils/logger.js";

// Operational alerts (Telegram). Never throws, never blocks a request for long.
// Enabled only when TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID are set.

const DEDUPE_WINDOW_MS = 10 * 60 * 1000;
const HOURLY_WINDOW_MS = 60 * 60 * 1000;
const DEFAULT_MAX_PER_HOUR = 20;
const REQUEST_TIMEOUT_MS = 5000;
const MAX_MESSAGE_LENGTH = 3500; // Telegram limit is 4096

const LEVEL_PREFIX = {
  critical: "[KRİTİK]",
  error: "[HATA]",
  warning: "[UYARI]",
  info: "[BİLGİ]",
};

const state =
  globalThis.__ceplifeAlertState ||
  (globalThis.__ceplifeAlertState = {
    lastSentByKey: new Map(),
    sentTimestamps: [],
    suppressedSinceLast: 0,
  });

function getConfig(env = process.env) {
  const token = String(env.TELEGRAM_BOT_TOKEN || "").trim();
  const chatId = String(env.TELEGRAM_CHAT_ID || "").trim();
  const maxPerHour = Number(env.ALERT_MAX_PER_HOUR || DEFAULT_MAX_PER_HOUR);
  return {
    enabled: Boolean(token && chatId),
    token,
    chatId,
    maxPerHour: Number.isFinite(maxPerHour) && maxPerHour > 0 ? maxPerHour : DEFAULT_MAX_PER_HOUR,
    environment: String(env.APP_ENV_NAME || env.NODE_ENV || "").trim(),
  };
}

export function isAlertingEnabled(env = process.env) {
  return getConfig(env).enabled;
}

function formatDetails(details) {
  if (details == null) return "";
  if (typeof details === "string") return details;
  try {
    return JSON.stringify(details, null, 2);
  } catch {
    return String(details);
  }
}

export function formatAlertText({ level = "error", title = "", details, environment = "" }) {
  const prefix = LEVEL_PREFIX[level] || LEVEL_PREFIX.error;
  const env = environment ? ` [${environment}]` : "";
  const body = formatDetails(details);
  const text = `${prefix}${env} CepLife\n${title}${body ? `\n\n${body}` : ""}`;
  return text.length > MAX_MESSAGE_LENGTH ? `${text.slice(0, MAX_MESSAGE_LENGTH)}…` : text;
}

/**
 * Returns true when an alert with this key may be sent now, and records it.
 * Same key: at most once per DEDUPE_WINDOW_MS. All keys: at most maxPerHour.
 */
export function shouldSendAlert(dedupeKey, { now = Date.now(), maxPerHour = DEFAULT_MAX_PER_HOUR } = {}) {
  for (const [key, sentAt] of state.lastSentByKey) {
    if (now - sentAt >= DEDUPE_WINDOW_MS) state.lastSentByKey.delete(key);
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

  if (dedupeKey) state.lastSentByKey.set(dedupeKey, now);
  state.sentTimestamps.push(now);
  return true;
}

export function resetAlertState() {
  state.lastSentByKey.clear();
  state.sentTimestamps = [];
  state.suppressedSinceLast = 0;
}

/**
 * Sends an operational alert. Fire-and-forget safe: resolves to true when sent,
 * false when disabled, deduped, rate limited or failed. Never throws.
 */
export async function notifyAlert(
  { level = "error", title = "", details = null, dedupeKey = "" } = {},
  { env = process.env, fetchImpl = globalThis.fetch, now = Date.now() } = {}
) {
  try {
    const config = getConfig(env);
    if (!config.enabled || typeof fetchImpl !== "function") return false;

    const key = dedupeKey || `${level}:${title}`;
    if (!shouldSendAlert(key, { now, maxPerHour: config.maxPerHour })) return false;

    const suppressed = state.suppressedSinceLast;
    state.suppressedSinceLast = 0;
    let text = formatAlertText({ level, title, details, environment: config.environment });
    if (suppressed > 0) {
      text += `\n\n(${suppressed} benzer uyarı bastırıldı)`;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetchImpl(
        `https://api.telegram.org/bot${config.token}/sendMessage`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            chat_id: config.chatId,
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
    } finally {
      clearTimeout(timer);
    }
  } catch (error) {
    // Never log the URL: it contains the bot token.
    logger.warn({ errName: error?.name, errMessage: error?.message }, "alert: telegram send failed");
    return false;
  }
}
