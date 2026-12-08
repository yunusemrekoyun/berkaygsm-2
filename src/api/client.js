const BASE_URL = (process.env.NEXT_PUBLIC_API_URL || "/api").replace(/\/$/, "");

const ACCESS_KEY = "accessToken";
const USER_KEY = "authUser";
let accessTokenMemory = null;
let legacyAccessTokenCleared = false;
let userCacheMemory = null;
let legacyUserCacheCleared = false;
let sessionRestoreAttempted = false;

const canUseLocalStorage = () =>
  typeof window !== "undefined" && typeof window.localStorage !== "undefined";

const canUseSessionStorage = () =>
  typeof window !== "undefined" && typeof window.sessionStorage !== "undefined";

const getLocalStorage = () =>
  canUseLocalStorage() ? window.localStorage : null;

const getUserStorage = () =>
  canUseSessionStorage() ? window.sessionStorage : null;

const clearLegacyAccessToken = () => {
  if (legacyAccessTokenCleared) return;
  const storage = getLocalStorage();
  if (!storage) return;
  try {
    storage.removeItem(ACCESS_KEY);
    legacyAccessTokenCleared = true;
  } catch {
    // ignore storage cleanup failures
  }
};

const clearLegacyUserCache = () => {
  if (legacyUserCacheCleared) return;
  const storage = getLocalStorage();
  if (!storage) return;
  try {
    storage.removeItem(USER_KEY);
    legacyUserCacheCleared = true;
  } catch {
    // ignore storage cleanup failures
  }
};

export const getAccessToken = () => {
  clearLegacyAccessToken();
  return accessTokenMemory;
};

export const setAccessToken = (token) => {
  accessTokenMemory = token ? String(token) : null;
  if (accessTokenMemory) {
    sessionRestoreAttempted = false;
  }
  clearLegacyAccessToken();
};

export const getUser = () => {
  if (userCacheMemory) return userCacheMemory;
  clearLegacyUserCache();
  const storage = getUserStorage();
  if (!storage) return null;
  try {
    const parsed = JSON.parse(storage.getItem(USER_KEY) || "null");
    userCacheMemory = parsed;
    return parsed;
  } catch {
    return null;
  }
};

export const setUser = (user) => {
  const storage = getUserStorage();
  userCacheMemory = user || null;
  clearLegacyUserCache();
  if (!storage) return;
  if (user) {
    storage.setItem(USER_KEY, JSON.stringify(user));
  } else {
    storage.removeItem(USER_KEY);
  }
};

export const clearAuthState = () => {
  sessionRestoreAttempted = false;
  setAccessToken(null);
  setUser(null);
};

export const hasAuthSession = () => Boolean(getAccessToken() || getUser());
export const hasAttemptedSessionRestore = () => sessionRestoreAttempted;
export const markSessionRestoreAttempted = () => {
  sessionRestoreAttempted = true;
};

function buildHeaders({ body, headers = {}, auth }) {
  const isFormData =
    typeof FormData !== "undefined" && body instanceof FormData;
  return {
    ...(!isFormData && body ? { "Content-Type": "application/json" } : {}),
    ...(auth && getAccessToken()
      ? { Authorization: `Bearer ${getAccessToken()}` }
      : {}),
    ...headers,
  };
}

const emitAdminAction = (type, detail) => {
  if (typeof window === "undefined") return;
  try {
    window.dispatchEvent(
      new CustomEvent("admin-action", { detail: { type, ...detail } })
    );
  } catch {
    // ignore dispatch failures
  }
};

const emitUiLoading = (type, detail) => {
  if (typeof window === "undefined") return;
  try {
    window.dispatchEvent(
      new CustomEvent("ui-loading", { detail: { type, ...detail } })
    );
  } catch {
    // ignore dispatch failures
  }
};

async function request(
  path,
  { method = "GET", body, headers, auth = false, ui = "auto", cache } = {}
) {
  const resolvedHeaders = buildHeaders({ body, headers, auth });
  const methodUpper = String(method || "GET").toUpperCase();
  const isMutating = !["GET", "HEAD", "OPTIONS"].includes(methodUpper);
  const adminActionEnabled = auth && isMutating && ui !== false;
  const actionId =
    adminActionEnabled
      ? `${Date.now()}-${Math.random().toString(36).slice(2)}`
      : null;
  const uiEnabled = ui === true || (ui !== false && isMutating);
  const uiId = uiEnabled
    ? `${Date.now()}-${Math.random().toString(36).slice(2)}`
    : null;

  if (actionId) {
    emitAdminAction("start", { id: actionId, method: methodUpper, path });
  }
  if (uiId) {
    emitUiLoading("start", { id: uiId, method: methodUpper, path });
  }

  try {
    const response = await fetch(BASE_URL + path, {
      method,
      headers: resolvedHeaders,
      body: body
        ? body instanceof FormData
          ? body
          : JSON.stringify(body)
        : undefined,
      credentials: "include",
      ...(cache ? { cache } : {}),
    });
    return response;
  } finally {
    if (actionId) {
      emitAdminAction("end", { id: actionId });
    }
    if (uiId) {
      emitUiLoading("end", { id: uiId });
    }
  }
}

// ─── API errors ───────────────────────────────────────────────────────────────
// Single place where HTTP failures become user-facing messages.
// - 4xx: the server's intentional message is shown.
// - 5xx / network: a friendly generic message (+ the server's error id, if any).
// For backward compatibility `error.message` stays a JSON string with a
// `message` field, because many screens do JSON.parse(error.message).

export const GENERIC_ERROR_MESSAGE =
  "Beklenmeyen bir hata oluştu. Lütfen daha sonra tekrar deneyin.";
export const NETWORK_ERROR_MESSAGE =
  "Sunucuya ulaşılamadı. İnternet bağlantınızı kontrol edip tekrar deneyin.";

const STATUS_FALLBACK_MESSAGES = {
  401: "Oturumunuzun süresi doldu. Lütfen tekrar giriş yapın.",
  403: "Bu işlem için yetkiniz yok.",
  404: "İstenen kayıt bulunamadı.",
  413: "İstek içeriği çok büyük.",
  429: "Çok fazla istek. Lütfen daha sonra tekrar deneyin.",
};

export class ApiError extends Error {
  constructor({ status = 0, message, code = null, errorId = null, data = null } = {}) {
    const userMessage = message || GENERIC_ERROR_MESSAGE;
    const payload =
      data && typeof data === "object" && !Array.isArray(data) ? { ...data } : {};
    payload.message = userMessage;
    if (code) payload.code = code;
    if (errorId) payload.errorId = errorId;
    super(JSON.stringify(payload));
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.errorId = errorId;
    this.data = data;
    this.userMessage = userMessage;
  }
}

const withErrorId = (message, errorId) =>
  errorId ? `${message} (Hata kodu: ${errorId})` : message;

/** Builds an ApiError from a non-ok status and raw response text. */
export function buildApiError(status, text = "") {
  let data = null;
  try {
    const parsed = text ? JSON.parse(text) : null;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) data = parsed;
  } catch {
    data = null;
  }
  const code = typeof data?.code === "string" ? data.code : null;
  const errorId = typeof data?.errorId === "string" ? data.errorId : null;
  const serverMessage =
    typeof data?.message === "string" && data.message.trim() ? data.message : "";

  if (status >= 500) {
    // Only trust a 5xx message that our API sanitized (it carries an errorId);
    // anything else (proxy HTML pages, raw driver errors) gets the generic text.
    const base = errorId && serverMessage ? serverMessage : GENERIC_ERROR_MESSAGE;
    return new ApiError({ status, message: withErrorId(base, errorId), code, errorId, data });
  }

  const message =
    serverMessage ||
    STATUS_FALLBACK_MESSAGES[status] ||
    `İstek tamamlanamadı (HTTP ${status}).`;
  return new ApiError({ status, message, code, errorId, data });
}

export function networkError(cause) {
  const error = new ApiError({ status: 0, message: NETWORK_ERROR_MESSAGE, code: "NETWORK_ERROR" });
  if (cause) error.cause = cause;
  return error;
}

/** Human readable message for any error thrown by http(). */
export function getApiErrorMessage(error, fallback = GENERIC_ERROR_MESSAGE) {
  if (!error) return fallback;
  if (error instanceof ApiError) return error.userMessage || fallback;
  const raw = typeof error === "string" ? error : error?.message;
  if (typeof raw !== "string" || !raw) return fallback;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.message === "string" && parsed.message) return parsed.message;
  } catch {
    // not JSON
  }
  return raw;
}

// ─── Session refresh / auth loss ──────────────────────────────────────────────
// refreshSession() tells apart a session that is really gone ("unauthorized")
// from a refresh that could not be completed right now ("unavailable": network
// error, timeout, rate limit or 5xx). Only the former logs the user out.

export const REFRESH_OK = "ok";
export const REFRESH_UNAUTHORIZED = "unauthorized";
export const REFRESH_UNAVAILABLE = "unavailable";

// Fired on window when the server rejects the session for good, so long-lived
// screens (admin panel polling) can stop instead of retrying forever.
export const AUTH_LOST_EVENT = "auth-lost";

export function handleAuthLost() {
  clearAuthState();
  if (typeof window === "undefined") return;
  try {
    window.dispatchEvent(new CustomEvent(AUTH_LOST_EVENT));
  } catch {
    // ignore dispatch failures
  }
}

function isTransientRefreshStatus(status) {
  return status === 408 || status === 429 || status >= 500;
}

let refreshPromise = null;

export function refreshSession() {
  if (!refreshPromise) {
    refreshPromise = (async () => {
      try {
        const response = await request("/auth/refresh", {
          method: "POST",
          ui: false,
        });
        if (isTransientRefreshStatus(response.status)) {
          return REFRESH_UNAVAILABLE;
        }
        if (!response.ok) return REFRESH_UNAUTHORIZED;
        const data = await response.json();
        if (data?.accessToken) {
          setAccessToken(data.accessToken);
          return REFRESH_OK;
        }
        return REFRESH_UNAUTHORIZED;
      } catch {
        return REFRESH_UNAVAILABLE;
      } finally {
        refreshPromise = null;
      }
    })();
  }
  return refreshPromise;
}

export async function refreshAccessToken() {
  return (await refreshSession()) === REFRESH_OK;
}

/**
 * Waits until a signed-in visitor has an access token again (after a full page
 * load only the cached user survives). Resolves false for guests without
 * refreshing, so callers can skip auth-only requests instead of hitting a 401.
 */
export async function ensureSessionRestored() {
  if (getAccessToken()) return true;
  if (!getUser()) return false;
  const outcome = await refreshSession();
  if (outcome === REFRESH_UNAUTHORIZED) handleAuthLost();
  return outcome === REFRESH_OK;
}

export async function http(
  path,
  {
    method = "GET",
    body,
    headers = {},
    auth = false,
    retry = true,
    ui = "auto",
    cache,
  } = {}
) {
  let response;
  try {
    response = await request(path, {
      method,
      body,
      headers,
      auth,
      ui,
      cache,
    });
  } catch (error) {
    if (error?.name === "AbortError") throw error;
    throw networkError(error);
  }

  if (auth && response.status === 401 && retry) {
    const outcome = await refreshSession();
    if (outcome === REFRESH_OK) {
      return http(path, {
        method,
        body,
        headers,
        auth,
        retry: false,
        ui,
        cache,
      });
    }
    // The refresh endpoint could not be reached: keep the session, the caller
    // sees a transient error and can try again.
    if (outcome === REFRESH_UNAVAILABLE) throw networkError();
  }

  if (auth && response.status === 401) {
    handleAuthLost();
  }

  if (auth && response.status === 403 && path.startsWith("/auth/me")) {
    clearAuthState();
  }

  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw buildApiError(response.status, text);
  }

  if (response.status === 204 || response.status === 205) return null;

  const contentType = response.headers.get("content-type") || "";
  const text = await response.text().catch(() => "");
  if (!text) return null;

  if (contentType.includes("application/json")) {
    return JSON.parse(text);
  }

  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export const toQueryString = (params = {}) => {
  const search = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value === undefined || value === null) return;
    if (value === "") return;
    search.append(key, value);
  });
  const qs = search.toString();
  return qs ? `?${qs}` : "";
};
