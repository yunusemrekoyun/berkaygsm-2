import { isSafePublicId } from "../media/assetId.js";

export const PRODUCT_IMAGE_FOLDER = "products";

/**
 * Parses the `removeImagePublicIds` field of a product update. Accepts an
 * array, a JSON array string or a comma separated string.
 */
export function parseRemoveImageIds(value) {
  if (value == null || value === "") return [];
  let ids = [];
  if (Array.isArray(value)) {
    ids = value;
  } else {
    const trimmed = String(value).trim();
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) ids = parsed;
      } catch {
        // fall back to comma split
      }
    }
    if (!ids.length) ids = trimmed.split(",");
  }
  return [...new Set(ids.map((id) => String(id ?? "").trim()).filter(Boolean))];
}

/**
 * Decides which images a product update may remove. Only ids that are
 * actually attached to this product are honoured; anything else in the
 * request is ignored. Of the removed images, only those stored under the
 * products folder are eligible for deletion from media storage.
 */
export function planProductImageRemoval(productImages = [], requestedIds = []) {
  const requested = new Set(requestedIds);
  const kept = [];
  const removedIds = [];
  for (const image of productImages || []) {
    const publicId = image?.publicId ? String(image.publicId) : "";
    if (publicId && requested.has(publicId)) {
      removedIds.push(publicId);
    } else {
      kept.push(image);
    }
  }
  const deletableIds = removedIds.filter((id) => isDeletableProductImageId(id));
  return { kept, removedIds, deletableIds };
}

export function isDeletableProductImageId(publicId) {
  return isSafePublicId(publicId, { folder: PRODUCT_IMAGE_FOLDER });
}
