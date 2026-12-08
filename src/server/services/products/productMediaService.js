// Product images: upload to Cloudinary, ordering of existing + new images and
// clean-up of files no other product or set uses.
import Product from "../../models/Product.js";
import SetModel from "../../models/Set.js";
import {
  uploadBufferToCloudinary,
  deleteFromCloudinary,
} from "../../utils/cloudinaryUpload.js";
import { resolveMediaFolder } from "../../media/config.js";
import { extractAssetList } from "../../utils/uploadPayload.js";

export function parseImageOrder(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw
      .flatMap((item) => parseImageOrder(item))
      .filter(Boolean);
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          return parsed.map((item) => String(item).trim()).filter(Boolean);
        }
      } catch {
        return [];
      }
    }
    return trimmed
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
  }
  return [];
}

export function orderProductImages(existingImages = [], newImages = [], imageOrder = []) {
  if (!imageOrder.length) return [...existingImages, ...newImages];

  const existingMap = new Map(
    existingImages.map((image) => [`existing:${image.publicId}`, image])
  );
  const newMap = new Map(
    newImages.map((image, index) => [`new:${index}`, image])
  );

  const ordered = [];
  imageOrder.forEach((token) => {
    const image = existingMap.get(token) || newMap.get(token);
    if (!image) return;
    ordered.push(image);
    existingMap.delete(token);
    newMap.delete(token);
  });

  return [
    ...ordered,
    ...existingMap.values(),
    ...newMap.values(),
  ];
}

// Deletes product image files unless another product or a set still points
// at the same asset (images can be reused from the media library).
export async function deleteUnsharedProductImages(publicIds = [], productId) {
  const ids = [...new Set(publicIds.filter(Boolean))];
  if (!ids.length) return;
  const [otherProducts, sets] = await Promise.all([
    Product.find(
      { _id: { $ne: productId }, "images.publicId": { $in: ids } },
      { "images.publicId": 1 }
    ).lean(),
    SetModel.find({ "images.publicId": { $in: ids } }, { "images.publicId": 1 }).lean(),
  ]);
  const inUse = new Set();
  [...otherProducts, ...sets].forEach((doc) =>
    (doc.images || []).forEach((img) => img?.publicId && inUse.add(img.publicId))
  );
  const deletable = ids.filter((id) => !inUse.has(id));
  await Promise.allSettled(deletable.map((pid) => deleteFromCloudinary(pid, "image")));
}

// Cloudinary upload (buffer üzerinden)
async function uploadImages(files = [], folderHint = "products") {
  if (!Array.isArray(files) || !files.length) return [];
  const folder = resolveMediaFolder(folderHint);

  const uploads = files.map(async (file) => {
    const isVideo = file.mimetype?.startsWith("video/");
    const result = await uploadBufferToCloudinary(file.buffer, {
      folder,
      resource_type: isVideo ? "video" : "image",
    });
    return {
      url: result.secure_url,
      publicId: result.public_id,
      width: result.width,
      height: result.height,
      format: result.format,
    };
  });

  // One failed upload must not leave the others behind as orphans.
  const results = await Promise.allSettled(uploads);
  const failed = results.find((result) => result.status === "rejected");
  if (failed) {
    await discardUploadedImages(
      results.filter((result) => result.status === "fulfilled").map((result) => result.value.publicId)
    );
    throw failed.reason;
  }
  return results.map((result) => result.value);
}

/** Deletes files this request uploaded when the product could not be saved. */
export async function discardUploadedImages(publicIds = []) {
  const ids = (Array.isArray(publicIds) ? publicIds : []).filter(Boolean);
  if (!ids.length) return;
  await Promise.allSettled(ids.map((id) => deleteFromCloudinary(id, "image")));
}

// Yeni görseller: direct upload payload (req.body.images) + buffer → Cloudinary.
// `uploadedPublicIds` lists only the files uploaded here from buffers; direct
// uploads may be reused library assets and are never discarded.
export async function collectNewProductImages(files, rawImages) {
  const fileList = Array.isArray(files) ? files : [];
  const directImages = extractAssetList(rawImages, { folder: "products" });
  const uploadedImages = fileList.length
    ? await uploadImages(fileList, "products")
    : [];
  return Object.assign([...directImages, ...uploadedImages], {
    uploadedPublicIds: uploadedImages.map((image) => image.publicId).filter(Boolean),
  });
}
