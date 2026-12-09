import { NextResponse } from "next/server";
import cookie from "cookie";
import {
  parseMultipart,
  assertUploadLimits,
  applyUploadMode,
} from "./multipart.js";
import { getClientIp } from "./utils/clientIp.js";
import {
  AppError,
  INVALID_BODY_MESSAGE,
  buildErrorPayload,
  createErrorId,
  payloadTooLarge,
  resolveErrorStatus,
  sanitizeServerPayload,
} from "./errors.js";
import { reportServerError } from "./errorReporter.js";

const METHODS_WITH_BODY = new Set(["POST", "PUT", "PATCH", "DELETE"]);

const MB = 1024 * 1024;
// Default cap for routes without an upload config (JSON / urlencoded / small
// multipart forms). Upload routes derive their cap from their own limits.
const DEFAULT_BODY_LIMIT_BYTES = (() => {
  const configured = Number(process.env.API_MAX_BODY_BYTES);
  return Number.isFinite(configured) && configured > 0 ? configured : 1 * MB;
})();
const MULTIPART_OVERHEAD_BYTES = 2 * MB;
const DEFAULT_UPLOAD_MAX_FILES = 10;
const DEFAULT_UPLOAD_FILE_MB = 5;

/** Maximum accepted request body size (bytes) for a route. */
export function resolveBodyLimit(upload = null, defaultLimit = DEFAULT_BODY_LIMIT_BYTES) {
  if (!upload) return defaultLimit;
  const limits = upload.limits || {};
  const perFileMb = Number(limits.maxFileSizeMb) > 0 ? Number(limits.maxFileSizeMb) : DEFAULT_UPLOAD_FILE_MB;
  let maxFiles = Number(limits.maxFiles) > 0 ? Number(limits.maxFiles) : null;
  if (maxFiles == null) {
    if (upload.type === "single") maxFiles = 1;
    else if (upload.type === "fields" && Array.isArray(upload.fields) && upload.fields.length) {
      maxFiles = upload.fields.length;
    } else maxFiles = DEFAULT_UPLOAD_MAX_FILES;
  }
  return Math.max(defaultLimit, Math.ceil(perFileMb * MB * maxFiles + MULTIPART_OVERHEAD_BYTES));
}

function buildHeaders(request) {
  const headers = {};
  request.headers.forEach((value, key) => {
    headers[key.toLowerCase()] = value;
  });
  return headers;
}

function parseCookies(request) {
  const header = request.headers.get("cookie") || "";
  return cookie.parse(header);
}

function readContentLength(request) {
  const raw = request.headers.get("content-length");
  if (raw == null || raw === "") return null;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

// Reads a body without a Content-Length header, aborting once `limit` is hit.
async function readBodyWithLimit(request, limit) {
  if (!request.body) return Buffer.alloc(0);
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      reader.cancel().catch(() => {});
      throw payloadTooLarge();
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)));
}

function urlEncodedToObject(text) {
  const params = new URLSearchParams(text);
  const body = {};
  params.forEach((value, key) => {
    body[key] = value;
  });
  return body;
}

/**
 * Parses the request body. Rejects oversize bodies before reading them
 * (Content-Length) and caps streaming reads when the header is missing.
 */
export async function parseBody(request, { limit = DEFAULT_BODY_LIMIT_BYTES } = {}) {
  if (!METHODS_WITH_BODY.has(request.method)) return { body: {}, filesByField: {} };

  const contentType = request.headers.get("content-type") || "";
  const isMultipart = contentType.includes("multipart/form-data");
  const isJson = contentType.includes("application/json");
  const isUrlEncoded = contentType.includes("application/x-www-form-urlencoded");
  if (!isMultipart && !isJson && !isUrlEncoded) return { body: {}, filesByField: {} };

  const contentLength = readContentLength(request);
  if (contentLength != null && contentLength > limit) {
    throw payloadTooLarge();
  }

  // Without Content-Length (chunked), buffer with a hard cap first.
  let source = request;
  if (contentLength == null) {
    const buffer = await readBodyWithLimit(request, limit);
    source = new Request(request.url, {
      method: request.method,
      headers: { "content-type": contentType },
      body: buffer.length ? buffer : null,
    });
  }

  if (isMultipart) {
    try {
      const { fields, filesByField } = await parseMultipart(source);
      return { body: fields, filesByField };
    } catch (error) {
      if (error?.status) throw error;
      throw new AppError(400, INVALID_BODY_MESSAGE, { code: "INVALID_BODY" });
    }
  }

  if (isJson) {
    try {
      const json = await source.json();
      return { body: json || {}, filesByField: {} };
    } catch {
      return { body: {}, filesByField: {} };
    }
  }

  try {
    const text = await source.text();
    return { body: urlEncodedToObject(text), filesByField: {} };
  } catch {
    return { body: {}, filesByField: {} };
  }
}

export function serializeCookie(name, value, options = {}) {
  const maxAge =
    typeof options.maxAge === "number" ? Math.floor(options.maxAge / 1000) : undefined;
  const sameSite = String(options.sameSite || "lax").toLowerCase();
  return cookie.serialize(name, value ?? "", {
    httpOnly: options.httpOnly ?? false,
    secure: options.secure ?? false,
    sameSite: ["strict", "lax", "none"].includes(sameSite) ? sameSite : "lax",
    ...(options.domain ? { domain: options.domain } : {}),
    path: options.path || "/",
    ...(maxAge !== undefined ? { maxAge } : {}),
    ...(maxAge === 0 ? { expires: new Date(0) } : {}),
  });
}

class ResponseMock {
  constructor() {
    this.statusCode = 200;
    this.headers = new Headers();
    this.cookies = [];
    this.body = undefined;
    this.jsonBody = undefined;
    this.sent = false;
    // Set by a handler whose 5xx answer is expected (the health probe).
    this.expectedServerError = false;
  }

  status(code) {
    this.statusCode = code;
    return this;
  }

  setHeader(key, value) {
    this.headers.set(key, value);
    return this;
  }

  set(obj = {}) {
    Object.entries(obj).forEach(([key, value]) => {
      this.headers.set(key, value);
    });
    return this;
  }

  json(payload) {
    this.jsonBody = payload;
    this.body = undefined;
    this.sent = true;
    return this;
  }

  send(payload) {
    this.body = payload;
    this.jsonBody = undefined;
    this.sent = true;
    return this;
  }

  cookie(name, value, options = {}) {
    this.cookies.push({ name, value, options });
    return this;
  }

  clearCookie(name, options = {}) {
    this.cookies.push({
      name,
      value: "",
      options: { ...options, maxAge: 0 },
    });
    return this;
  }

  toNextResponse() {
    let response;
    if (this.jsonBody !== undefined) {
      response = NextResponse.json(this.jsonBody, {
        status: this.statusCode,
        headers: this.headers,
      });
    } else if (this.body !== undefined) {
      response = new NextResponse(this.body, {
        status: this.statusCode,
        headers: this.headers,
      });
    } else {
      response = new NextResponse(null, { status: this.statusCode, headers: this.headers });
    }

    // One Set-Cookie line per call. response.cookies.set() keys cookies by
    // name only, so clearing the same cookie on two paths (logout) kept just
    // the last line and the real refresh cookie was never removed.
    this.cookies.forEach(({ name, value, options }) => {
      response.headers.append("Set-Cookie", serializeCookie(name, value, options));
    });

    return response;
  }
}

function resolveUserId(req) {
  const user = req?.user;
  if (!user) return undefined;
  const id = user._id ?? user.id ?? user.userId;
  return id != null ? String(id) : undefined;
}

async function runChain(chain, req, res) {
  let index = -1;
  const next = async (err) => {
    if (err) throw err;
    index += 1;
    const handler = chain[index];
    if (!handler) return;
    let nextCalled = false;
    const wrappedNext = (error) => {
      nextCalled = true;
      return next(error);
    };
    await handler(req, res, wrappedNext);
    if (res.sent) return;
    if (!nextCalled && chain[index + 1]) {
      await next();
    }
  };
  await next();
}

/**
 * Splits a route's handler chain around body parsing. For upload routes every
 * handler but the last is guard middleware that must not touch `req.body`;
 * it runs first. Other routes keep the whole chain after the body (their body
 * is capped at the small default limit anyway).
 */
export function splitHandlersForBody(handlers = [], upload = null) {
  if (!upload || handlers.length < 2) return { beforeBody: [], afterBody: handlers };
  return {
    beforeBody: handlers.slice(0, -1),
    afterBody: handlers.slice(-1),
  };
}

/**
 * Central error boundary for the API. Every thrown error and every 5xx
 * response passes through here exactly once:
 * - 5xx: logged with route/method/status/userId/error, alerted (deduped),
 *   and the client gets a generic message + short errorId.
 * - 4xx: the intentional message is returned unchanged; nothing is logged.
 */
export async function runHandlers(
  request,
  {
    params = {},
    handlers = [],
    preHandlers = [],
    bodyType = "auto", // eslint-disable-line no-unused-vars -- kept for route option compatibility
    upload = null,
    route = null,
  } = {}
) {
  const url = new URL(request.url);
  const headers = buildHeaders(request);
  const req = {
    method: request.method,
    url: request.url,
    headers,
    query: Object.fromEntries(url.searchParams.entries()),
    params: params || {},
    cookies: parseCookies(request),
    body: {},
    ip: getClientIp(headers),
    file: null,
    files: undefined,
  };
  const res = new ResponseMock();
  const reportContext = () => ({
    method: request.method,
    route: route || url.pathname,
    path: url.pathname,
    userId: resolveUserId(req),
  });

  // Upload routes may carry several MB. Their guard middleware (auth, role,
  // media freeze, upload limiter) only needs headers, so it runs before the
  // multipart body is read: anonymous or unauthorised uploads are rejected
  // without buffering anything. The final handler gets the parsed body.
  const { beforeBody, afterBody } = splitHandlersForBody(handlers, upload);

  try {
    // Header-only middleware (rate limiting) runs before the body is read.
    const headerOnly = [...preHandlers, ...beforeBody];
    if (headerOnly.length) {
      await runChain(headerOnly, req, res);
      if (res.sent) return finalizeResponse(res, reportContext);
    }

    let parsed;
    try {
      parsed = await parseBody(request, { limit: resolveBodyLimit(upload) });
    } catch (error) {
      if (error?.status) throw error;
      throw new AppError(400, INVALID_BODY_MESSAGE, { code: "INVALID_BODY", cause: error });
    }
    req.body = parsed.body || {};
    const filesByField = parsed.filesByField || {};

    if (upload) {
      const limits = { ...(upload.limits || {}) };
      if (upload.type === "single" && limits.maxFiles == null) {
        limits.maxFiles = 1;
      }
      assertUploadLimits(filesByField, limits);
      applyUploadMode(req, filesByField, upload);
    }

    await runChain(afterBody, req, res);
  } catch (error) {
    return errorResponse(error, reportContext());
  }

  return finalizeResponse(res, reportContext);
}

export function errorResponse(error, context = {}) {
  const status = resolveErrorStatus(error);
  const errorId = status >= 500 ? createErrorId() : null;
  if (status >= 500) {
    reportServerError(error, { ...context, status, errorId });
  }
  const response = NextResponse.json(buildErrorPayload(error, status, errorId), { status });
  if (errorId) response.headers.set("X-Error-Id", errorId);
  return response;
}

function finalizeResponse(res, reportContext) {
  if (res.statusCode >= 500 && !res.expectedServerError) {
    const errorId = createErrorId();
    let originalMessage = null;
    if (res.jsonBody !== undefined) {
      const sanitized = sanitizeServerPayload(res.jsonBody, res.statusCode, errorId);
      res.jsonBody = sanitized.payload;
      originalMessage = sanitized.originalMessage;
    } else if (res.body !== undefined) {
      originalMessage = typeof res.body === "string" ? res.body.slice(0, 500) : null;
      const sanitized = sanitizeServerPayload({ message: originalMessage }, res.statusCode, errorId);
      res.body = undefined;
      res.jsonBody = sanitized.payload;
    }
    res.setHeader("X-Error-Id", errorId);
    reportServerError(null, {
      ...reportContext(),
      status: res.statusCode,
      errorId,
      originalMessage,
    });
  }
  return res.toNextResponse();
}
