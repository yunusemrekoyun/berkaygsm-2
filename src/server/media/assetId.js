import path from "path";
import { getMediaPublicBaseUrl, resolveScopedFolder } from "./config.js";

/**
 * Central source of truth for media identifier security.
 *
 * Every publicId that reaches a media provider (local disk or Cloudinary) or
 * that is accepted from a client payload must pass through these helpers.
 * Never build a filesystem path from a publicId without `resolveInsideRoot`.
 */

export const MAX_PUBLIC_ID_LENGTH = 300;

// Letters (incl. Turkish/Unicode), combining marks, digits, "_", "-", ".".
// Anything else (%, \, :, NUL, whitespace, ...) is rejected outright, which
// also neutralises URL-encoded traversal variants like "%2e%2e".
const SEGMENT_RE = /^[\p{L}\p{M}\p{N}_.-]+$/u;
const DOTS_ONLY_RE = /^\.+$/;

export class MediaAssetIdError extends Error {
  constructor(message = "Geçersiz medya kimliği", reason = "invalid") {
    super(message);
    this.name = "MediaAssetIdError";
    this.code = "INVALID_MEDIA_PUBLIC_ID";
    this.status = 400;
    this.reason = reason;
  }
}

export function isMediaAssetIdError(error) {
  return Boolean(error && error.code === "INVALID_MEDIA_PUBLIC_ID");
}

function normalizePrefix(prefix) {
  const trimmed = String(prefix || "")
    .trim()
    .replace(/^\/+|\/+$/g, "");
  return trimmed ? `${trimmed}/` : "";
}

/**
 * Prefixes a publicId may start with when it belongs to `folder`.
 * Covers both the local layout ("avatars/<id>") and the Cloudinary layout
 * ("<base>/avatars/<id>") so stored assets from either driver are recognised.
 */
export function getFolderPrefixes(folder) {
  const normalized = String(folder || "")
    .trim()
    .replace(/^\/+|\/+$/g, "");
  if (!normalized) return [];
  const prefixes = new Set([
    normalizePrefix(normalized),
    normalizePrefix(resolveScopedFolder(normalized)),
  ]);
  prefixes.delete("");
  return [...prefixes];
}

function resolveAllowedPrefixes({ allowedPrefixes, folder } = {}) {
  const list = [];
  if (Array.isArray(allowedPrefixes)) {
    allowedPrefixes.forEach((prefix) => {
      const normalized = normalizePrefix(prefix);
      if (normalized) list.push(normalized);
    });
  }
  if (folder) list.push(...getFolderPrefixes(folder));
  return list;
}

/**
 * Validates a publicId and returns it unchanged. Throws MediaAssetIdError.
 * Options: { allowedPrefixes?: string[], folder?: string }
 */
export function assertSafePublicId(publicId, options = {}) {
  if (typeof publicId !== "string" || !publicId) {
    throw new MediaAssetIdError("Medya kimliği boş olamaz", "empty");
  }
  if (publicId.length > MAX_PUBLIC_ID_LENGTH) {
    throw new MediaAssetIdError("Medya kimliği çok uzun", "too_long");
  }
  if (publicId.includes("\0")) {
    throw new MediaAssetIdError("Geçersiz medya kimliği", "nul");
  }
  if (publicId.includes("\\")) {
    throw new MediaAssetIdError("Geçersiz medya kimliği", "backslash");
  }
  if (publicId.startsWith("/") || path.isAbsolute(publicId)) {
    throw new MediaAssetIdError("Geçersiz medya kimliği", "absolute");
  }

  const segments = publicId.split("/");
  for (const segment of segments) {
    if (!segment) {
      throw new MediaAssetIdError("Geçersiz medya kimliği", "empty_segment");
    }
    if (DOTS_ONLY_RE.test(segment)) {
      throw new MediaAssetIdError("Geçersiz medya kimliği", "dot_segment");
    }
    if (!SEGMENT_RE.test(segment)) {
      throw new MediaAssetIdError("Geçersiz medya kimliği", "charset");
    }
  }

  const prefixes = resolveAllowedPrefixes(options);
  if (prefixes.length) {
    const matches = prefixes.some(
      (prefix) => publicId.startsWith(prefix) && publicId.length > prefix.length,
    );
    if (!matches) {
      throw new MediaAssetIdError(
        "Medya kimliği beklenen klasöre ait değil",
        "prefix",
      );
    }
  }

  return publicId;
}

export function isSafePublicId(publicId, options = {}) {
  try {
    assertSafePublicId(publicId, options);
    return true;
  } catch {
    return false;
  }
}

/**
 * path.resolve(root, ...segments) that is guaranteed to stay STRICTLY inside
 * root (root itself is rejected). Throws MediaAssetIdError otherwise.
 */
export function resolveInsideRoot(root, ...segments) {
  if (!root) {
    throw new MediaAssetIdError("Medya kök dizini tanımsız", "root");
  }
  const resolvedRoot = path.resolve(root);
  const parts = segments.map((segment) => String(segment ?? ""));
  if (parts.some((part) => part.includes("\0"))) {
    throw new MediaAssetIdError("Geçersiz medya yolu", "nul");
  }
  const target = path.resolve(resolvedRoot, ...parts);
  const rootWithSep = resolvedRoot.endsWith(path.sep)
    ? resolvedRoot
    : `${resolvedRoot}${path.sep}`;
  if (!target.startsWith(rootWithSep) || target.length <= rootWithSep.length) {
    throw new MediaAssetIdError("Medya yolu kök dizinin dışında", "outside_root");
  }
  return target;
}

/** Filesystem directory of a validated publicId under root. */
export function resolveAssetPath(root, publicId, ...rest) {
  assertSafePublicId(publicId);
  // An asset always lives at "<folder>/<id>". A single segment would resolve
  // to a whole folder (e.g. "avatars"), which a recursive delete would wipe.
  if (publicId.split("/").length < 2) {
    throw new MediaAssetIdError("Geçersiz medya kimliği", "single_segment");
  }
  return resolveInsideRoot(root, ...publicId.split("/"), ...rest);
}

// ------------------------------------------------------------------
// URL origin checks for client-supplied asset payloads
// ------------------------------------------------------------------

function parseUrl(value) {
  if (typeof value !== "string" || !value) return null;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    if (parsed.username || parsed.password) return null;
    return parsed;
  } catch {
    return null;
  }
}

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

function getLocalMediaBase() {
  const base = parseUrl(getMediaPublicBaseUrl());
  if (!base) return null;
  return {
    origin: base.origin,
    pathPrefix: `${base.pathname.replace(/\/+$/, "")}/`,
  };
}

function getCloudinaryCloudName() {
  const name = String(process.env.CLOUDINARY_CLOUD_NAME || "").trim();
  return name || null;
}

function isCloudinaryAccountUrl(parsed) {
  const cloudName = getCloudinaryCloudName();
  if (!cloudName) return false;
  return (
    parsed.protocol === "https:" &&
    parsed.hostname === "res.cloudinary.com" &&
    !parsed.port &&
    parsed.pathname.startsWith(`/${cloudName}/`)
  );
}

function isLocalMediaUrl(parsed) {
  const base = getLocalMediaBase();
  if (!base) return false;
  return (
    parsed.origin === base.origin && parsed.pathname.startsWith(base.pathPrefix)
  );
}

/** True when url is served by our media origin or our Cloudinary account. */
export function isAllowedMediaUrl(url) {
  const parsed = parseUrl(url);
  if (!parsed) return false;
  return isLocalMediaUrl(parsed) || isCloudinaryAccountUrl(parsed);
}

/**
 * True when url is an allowed media url AND actually points at publicId
 * (prevents pairing a valid id with an arbitrary file).
 */
export function isMediaUrlForPublicId(url, publicId) {
  const parsed = parseUrl(url);
  if (!parsed || typeof publicId !== "string" || !publicId) return false;
  const decodedPath = safeDecode(parsed.pathname);
  if (decodedPath === null) return false;

  if (isLocalMediaUrl(parsed)) {
    const base = getLocalMediaBase();
    return decodedPath.startsWith(`${safeDecode(base.pathPrefix)}${publicId}/`);
  }
  if (isCloudinaryAccountUrl(parsed)) {
    return (
      decodedPath.includes(`/${publicId}.`) ||
      decodedPath.endsWith(`/${publicId}`)
    );
  }
  return false;
}
