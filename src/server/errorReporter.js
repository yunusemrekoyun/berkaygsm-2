import { logger } from "./utils/logger.js";
import { notifyAlert } from "./services/alertService.js";
import { serializeError } from "./errors.js";

// Central place where server-side failures are reported: one structured log
// line, an optional Telegram alert (deduped) and an optional Sentry event.
// Every function here is best-effort and never throws.

const sentryState =
  globalThis.__ceplifeSentryState ||
  (globalThis.__ceplifeSentryState = { promise: null, client: null });

// Kept out of static analysis on purpose: @sentry/node is optional and must not
// change the Next.js server bundle when SENTRY_DSN is not configured.
const SENTRY_MODULE = "@sentry/node";

function loadSentry(env = process.env) {
  const dsn = String(env.SENTRY_DSN || "").trim();
  if (!dsn) return Promise.resolve(null);
  if (!sentryState.promise) {
    sentryState.promise = import(/* webpackIgnore: true */ /* turbopackIgnore: true */ SENTRY_MODULE)
      .then((Sentry) => {
        Sentry.init({
          dsn,
          environment: env.SENTRY_ENVIRONMENT || env.NODE_ENV || "production",
          tracesSampleRate: 0,
          sendDefaultPii: false,
        });
        sentryState.client = Sentry;
        return Sentry;
      })
      .catch((error) => {
        logger.warn(
          { errName: error?.name, errMessage: error?.message },
          "sentry: init skipped"
        );
        return null;
      });
  }
  return sentryState.promise;
}

function captureWithSentry(error, context) {
  loadSentry()
    .then((Sentry) => {
      if (!Sentry) return;
      Sentry.withScope((scope) => {
        Object.entries(context || {}).forEach(([key, value]) => {
          if (value != null) scope.setTag(key, String(value));
        });
        if (context?.userId) scope.setUser({ id: String(context.userId) });
        Sentry.captureException(error instanceof Error ? error : new Error(String(error)));
      });
    })
    .catch(() => {});
}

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
      title: `API ${status}: ${context.method || ""} ${context.route || context.path || ""}`.trim(),
      details: {
        errorId: context.errorId,
        error: err ? `${err.name}: ${err.message}` : context.originalMessage || null,
        path: context.path,
      },
      dedupeKey: `api:${context.method}:${context.route}:${errorName}`,
    });

    captureWithSentry(
      error || new Error(context.originalMessage || `HTTP ${status}`),
      {
        errorId: context.errorId,
        method: context.method,
        route: context.route,
        status,
        userId: context.userId,
      }
    );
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
      title: `Process ${kind}`,
      details: err ? `${err.name}: ${err.message}` : String(reason),
      dedupeKey: `process:${kind}:${err?.name || "unknown"}:${err?.message || ""}`.slice(0, 200),
    });
    captureWithSentry(reason, { kind });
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
