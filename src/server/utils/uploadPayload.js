import {
  isAllowedMediaUrl,
  isMediaUrlForPublicId,
  isSafePublicId,
} from "../media/assetId.js";

function parseMaybeJson(value) {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

/**
 * Normalises a client-supplied ("direct") asset payload.
 *
 * Returns null unless:
 *  - publicId passes the central media id validator, and, when
 *    `options.folder` / `options.allowedPrefixes` is given, lives under that
 *    folder (e.g. "avatars/" or "<base>/avatars/");
 *  - url is served by our media origin (MEDIA_PUBLIC_BASE_URL) or our
 *    Cloudinary account (CLOUDINARY_CLOUD_NAME) and points at that publicId.
 * An untrusted posterUrl is dropped instead of being stored.
 *
 * options: { folder?: string, allowedPrefixes?: string[] }
 */
export function normalizeAssetPayload(value, options = {}) {
  if (!value || typeof value !== "object") return null;
  const url = value.url || value.secure_url || value.secureUrl || "";
  const publicId =
    value.publicId || value.public_id || value.publicID || "";
  if (!url || !publicId) return null;
  if (typeof url !== "string" || typeof publicId !== "string") return null;

  const { folder, allowedPrefixes } = options || {};
  if (!isSafePublicId(publicId, { folder, allowedPrefixes })) return null;
  if (!isMediaUrlForPublicId(url, publicId)) return null;

  const rawPoster = value.posterUrl ?? value.poster_url;
  const posterUrl =
    rawPoster && isAllowedMediaUrl(rawPoster) ? rawPoster : undefined;

  return {
    url,
    publicId,
    width: value.width ?? value.w,
    height: value.height ?? value.h,
    format: value.format,
    posterUrl,
    resourceType: value.resourceType || value.resource_type,
    bytes: value.bytes,
    duration: value.duration,
  };
}

export function extractAssetList(input, options = {}) {
  if (!input) return [];
  const items = Array.isArray(input) ? input : [input];
  const results = [];
  items.forEach((item) => {
    const parsed = parseMaybeJson(item);
    if (Array.isArray(parsed)) {
      parsed.forEach((entry) => {
        const normalized = normalizeAssetPayload(entry, options);
        if (normalized) results.push(normalized);
      });
    } else {
      const normalized = normalizeAssetPayload(parsed, options);
      if (normalized) results.push(normalized);
    }
  });
  return results;
}

export function extractSingleAsset(input, options = {}) {
  const list = extractAssetList(input, options);
  return list[0] || null;
}
