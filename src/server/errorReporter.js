import { logger } from "./utils/logger.js";
import { notifyAlert } from "./services/alertService.js";
import { serializeError } from "./errors.js";

// Central place where server-side failures are reported: one structured log
// line and an operational alert (e-mail, deduped; see alertService).
// Every function here is best-effort and never throws.

const API_ALERT_DEDUPE_WINDOW_MS = 60 * 60 * 1000;

/**
 * Reports a server error (5xx or unhandled). Context must not contain request
 * bodies or secrets: { errorId, method, route, path, status, userId, originalMessage }.
 */
export function reportServerError(error, context = {}) {
  try {
    const err = serializeError(error);
    const status = context.status ?? 500;
    logger.error(
      {
        errorId: context.errorId,
        method: context.method,
        route: context.route,
        path: context.path,
        status,
        userId: context.userId || undefined,
        err: err || undefined,
        originalMessage: context.originalMessage || undefined,
      },
      "api: server error"
    );

    const errorName = err?.name || "ResponseError";
    void notifyAlert({
      level: "error",
      title: `Sunucu hatası ${status}: ${context.method || ""} ${context.route || context.path || ""}`.trim(),
      details: {
        errorId: context.errorId,
        error: err ? `${err.name}: ${err.message}` : context.originalMessage || null,
        path: context.path,
      },
      dedupeKey: `api:${context.method}:${context.route}:${errorName}`,
      // One route failing over and over must not eat the alert e-mail budget.
      // Callers with a known retry span (cron jobs) may ask for a longer window.
      dedupeWindowMs:
        Number(context.dedupeWindowMs) > 0 ? Number(context.dedupeWindowMs) : API_ALERT_DEDUPE_WINDOW_MS,
    });
  } catch {
    // reporting must never break the response path
  }
}

export function reportProcessError(kind, reason) {
  try {
    const err = serializeError(reason);
    logger.error({ kind, err }, `process: ${kind}`);
    void notifyAlert({
      level: "critical",
      title: `Yakalanmamış süreç hatası (${kind})`,
      details: err ? `${err.name}: ${err.message}` : String(reason),
      dedupeKey: `process:${kind}:${err?.name || "unknown"}:${err?.message || ""}`.slice(0, 200),
    });
  } catch {
    // never throw from a process hook
  }
}

/**
 * Registers process-level hooks once. Does not change crash semantics:
 * - uncaughtException is observed through "uncaughtExceptionMonitor".
 * - unhandledRejection: if no other listener exists (i.e. Next.js has not
 *   installed its own), the reason is rethrown so Node's default crash
 *   behaviour is preserved.
 */
export function registerProcessHooks(proc = process) {
  const flag = "__ceplifeProcessHooksRegistered";
  if (!proc || globalThis[flag]) return false;
  if (proc === process && process.env.VITEST) return false;
  globalThis[flag] = true;

  proc.on("uncaughtExceptionMonitor", (error) => {
    reportProcessError("uncaughtException", error);
  });

  const onRejection = (reason) => {
    reportProcessError("unhandledRejection", reason);
    if (proc.listenerCount("unhandledRejection") <= 1) {
      throw reason;
    }
  };
  proc.on("unhandledRejection", onRejection);
  return true;
}

export function resetProcessHooksForTests() {
  globalThis.__ceplifeProcessHooksRegistered = false;
}
