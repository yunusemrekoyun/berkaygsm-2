import crypto from "crypto";

// Single source of truth for API error shapes.
//
// - 4xx: the message is intentional and user-facing (validation, auth, etc.).
// - 5xx: the message is replaced by a generic Turkish text plus a short
//   error id, unless the error is an AppError with an explicit publicMessage.
//   The original message/stack is only written to server logs.

export const GENERIC_SERVER_ERROR_MESSAGE =
  "Beklenmeyen bir hata oluştu. Lütfen daha sonra tekrar deneyin.";
export const SERVICE_UNAVAILABLE_MESSAGE =
  "Hizmet geçici olarak kullanılamıyor. Lütfen biraz sonra tekrar deneyin.";
export const PAYLOAD_TOO_LARGE_MESSAGE = "İstek içeriği çok büyük";
export const INVALID_BODY_MESSAGE = "Geçersiz istek içeriği";

// 502/503/504 responses in this codebase are produced deliberately (payment
// provider timeouts, maintenance freezes, missing configuration) with curated
// Turkish messages; they are passed through. Every other 5xx (500 above all)
// is treated as an unexpected failure and sanitized.
const CURATED_SERVER_STATUSES = new Set([502, 503, 504]);

export class AppError extends Error {
  /**
   * @param {number} status HTTP status
   * @param {string} message internal message (logged; shown to the client for 4xx)
   * @param {{ code?: string, publicMessage?: string, details?: unknown, cause?: unknown }} [options]
   */
  constructor(status = 500, message = "", options = {}) {
    super(message || options.publicMessage || GENERIC_SERVER_ERROR_MESSAGE);
    this.name = "AppError";
    this.status = Number(status) || 500;
    this.code = options.code || null;
    this.publicMessage = options.publicMessage || null;
    this.details = options.details ?? null;
    if (options.cause) this.cause = options.cause;
  }
}

export const isAppError = (error) => error instanceof AppError;

export function badRequest(message, options) {
  return new AppError(400, message, options);
}

export function notFound(message = "Bulunamadı", options) {
  return new AppError(404, message, options);
}

export function payloadTooLarge(message = PAYLOAD_TOO_LARGE_MESSAGE) {
  return new AppError(413, message, { code: "PAYLOAD_TOO_LARGE" });
}

export function serviceUnavailable(publicMessage = SERVICE_UNAVAILABLE_MESSAGE, options = {}) {
  return new AppError(503, publicMessage, { ...options, publicMessage });
}

/** Short, log-searchable correlation id (8 hex chars). */
export function createErrorId() {
  return crypto.randomBytes(4).toString("hex");
}

export function resolveErrorStatus(error) {
  const status = Number(error?.status ?? error?.statusCode);
  if (Number.isInteger(status) && status >= 400 && status <= 599) return status;
  return 500;
}

/**
 * True when a 5xx message must be hidden from the client.
 * AppErrors with a publicMessage and the curated statuses are exempt.
 */
export function shouldSanitizeServerMessage(status, error = null) {
  if (status < 500) return false;
  if (isAppError(error) && error.publicMessage) return false;
  return !CURATED_SERVER_STATUSES.has(status);
}

/** Builds the JSON body for a thrown error. */
export function buildErrorPayload(error, status, errorId) {
  if (status < 500) {
    const payload = { message: error?.message || INVALID_BODY_MESSAGE };
    if (error?.code && typeof error.code === "string") payload.code = error.code;
    return payload;
  }

  if (!shouldSanitizeServerMessage(status, error)) {
    const payload = {
      message:
        (isAppError(error) && error.publicMessage) ||
        error?.message ||
        GENERIC_SERVER_ERROR_MESSAGE,
    };
    if (error?.code && typeof error.code === "string") payload.code = error.code;
    if (errorId) payload.errorId = errorId;
    return payload;
  }

  return { message: GENERIC_SERVER_ERROR_MESSAGE, ...(errorId ? { errorId } : {}) };
}

/**
 * Makes a JSON body produced by a controller (res.status(5xx).json(...)) safe
 * to send. Returns { payload, originalMessage }.
 */
export function sanitizeServerPayload(payload, status, errorId) {
  if (status < 500) return { payload, originalMessage: null };
  const isObject = payload && typeof payload === "object" && !Array.isArray(payload);
  const originalMessage = isObject && typeof payload.message === "string" ? payload.message : null;

  if (!shouldSanitizeServerMessage(status)) {
    if (!isObject) return { payload, originalMessage };
    return { payload: { ...payload, errorId: payload.errorId || errorId }, originalMessage };
  }

  const safe = { message: GENERIC_SERVER_ERROR_MESSAGE, errorId };
  if (isObject && typeof payload.code === "string") safe.code = payload.code;
  return { payload: safe, originalMessage };
}

/** Plain, serializable error summary for logs (never includes bodies). */
export function serializeError(error) {
  if (!error) return null;
  if (typeof error !== "object") return { message: String(error) };
  return {
    name: error.name || "Error",
    message: error.message || "",
    code: error.code ?? undefined,
    stack: error.stack || undefined,
  };
}
