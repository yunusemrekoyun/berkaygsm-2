import { isMediaAssetIdError } from "../media/assetId.js";
import { deleteMediaAsset, uploadBufferToMedia } from "../media/provider.js";
import { logger } from "./logger.js";

export function uploadBufferToCloudinary(buffer, options = {}) {
  return uploadBufferToMedia(buffer, {
    ...options,
    resourceType: options.resourceType || options.resource_type || "image",
  });
}

/**
 * Deletes a stored asset reference. Invalid / unsafe publicIds (e.g. legacy or
 * tampered DB values) are never passed to the provider: they are logged and
 * skipped so cleanup paths cannot be abused and cannot break the caller.
 */
export async function deleteFromCloudinary(publicId, resourceType = "image") {
  if (!publicId) return undefined;
  try {
    return await deleteMediaAsset(publicId, resourceType);
  } catch (error) {
    if (isMediaAssetIdError(error)) {
      logger.warn(
        { publicId: String(publicId).slice(0, 200), reason: error.reason },
        "Refused to delete media asset with unsafe publicId",
      );
      return { result: "invalid_public_id" };
    }
    throw error;
  }
}
