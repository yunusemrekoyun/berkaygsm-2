// Product writes: create/update from the admin form (fields, translations,
// images, stock rows), delete with assets, and bulk price adjustment.
import Product from "../../models/Product.js";
import StockItem from "../../models/StockItem.js";
import {
  DEFAULT_LANG,
  pickLocalizedPayload,
  syncDocTranslations,
} from "../../utils/i18n.js";
import {
  isDeletableProductImageId,
  parseRemoveImageIds,
  planProductImageRemoval,
} from "../../utils/productImageRemoval.js";
import {
  normalizeArray,
  parseBool,
  parseCustomAttributeInput,
} from "./productInput.js";
import {
  collectNewProductImages,
  discardUploadedImages,
  deleteUnsharedProductImages,
  orderProductImages,
  parseImageOrder,
} from "./productMediaService.js";
import {
  assertProductStockSkusFree,
  syncProductStockRows,
} from "./productStockService.js";
import {
  applyProductTrTranslation,
  buildProductTrTranslation,
} from "./productPresenter.js";
import { resolveCategory } from "./productQueryService.js";

/**
 * Creates a product in the default language from the admin form. Name and
 * price must already be validated; `price` is the parsed number.
 */
export async function createProductFromInput({ body, files, price }) {
  const {
    name,
    description,
    careInstructions,
    details,
    category,
    colors,
    sizes,
    showColors,
    showSizes,
    customAttribute,
    isActive,
    listedInCatalog,
    sku,
    imageOrder,
  } = body;

  const categoryDoc = category ? await resolveCategory(category) : null;

  // 🔁 customAttribute’ı da normalize et (yüklemeden önce: hatalıysa dosya yüklenmez)
  const normalizedAttr = parseCustomAttributeInput(customAttribute);

  // Görseller → Cloudinary (direct upload destekli)
  const uploadedAssets = await collectNewProductImages(files, body.images);
  const images = orderProductImages(
    [],
    uploadedAssets,
    parseImageOrder(imageOrder)
  );

  let doc;
  try {
    doc = new Product({
      name: String(name).trim(),
      price,
      description: description ?? "",
      careInstructions: careInstructions ?? "",
      details: normalizeArray(details),
      category: categoryDoc?._id ?? null,
      colors: normalizeArray(colors),
      sizes: normalizeArray(sizes),
      showColors: parseBool(showColors, true),
      showSizes: parseBool(showSizes, true),
      customAttribute: normalizedAttr,
      isActive: parseBool(isActive, true),
      listedInCatalog: parseBool(listedInCatalog, true),
      sku: sku ? String(sku).trim().toUpperCase() : undefined,
      images, // ← artık {url, publicId, ...} dolu
    });

    const incomingTranslations = pickLocalizedPayload(body);
    syncDocTranslations(
      doc,
      incomingTranslations,
      buildProductTrTranslation,
      applyProductTrTranslation
    );

    await assertProductStockSkusFree(doc._id, body?.stockRows);
    await doc.save();
  } catch (err) {
    // The product was not saved: the files uploaded for it would be orphans.
    await discardUploadedImages(uploadedAssets.uploadedPublicIds);
    throw err;
  }
  await syncProductStockRows(doc._id, body?.stockRows);
  return doc;
}

/**
 * Applies the admin form to an existing product and saves it. Text fields go
 * to the document for the default language, to translations otherwise. A
 * given price must already be validated.
 */
export async function updateProductFromInput(product, { body, files, lang }) {
  const {
    name,
    price,
    description,
    careInstructions,
    details,
    category,
    colors,
    sizes,
    showColors,
    showSizes,
    customAttribute,
    isActive,
    listedInCatalog,
    sku,
    removeImagePublicIds,
    imageOrder,
  } = body;

  const incomingTranslations = pickLocalizedPayload(body);
  const ensureLangBucket = () => {
    if (!incomingTranslations[lang]) incomingTranslations[lang] = {};
    return incomingTranslations[lang];
  };

  if (name !== undefined) {
    const normalizedName = String(name).trim();
    if (lang === DEFAULT_LANG) {
      product.name = normalizedName;
    } else {
      ensureLangBucket().name = normalizedName;
    }
  }
  if (price !== undefined) {
    product.price = Number(price);
  }
  if (description !== undefined) {
    const normalizedDescription = description == null ? "" : String(description);
    if (lang === DEFAULT_LANG) {
      product.description = normalizedDescription;
    } else {
      ensureLangBucket().description = normalizedDescription;
    }
  }
  if (careInstructions !== undefined) {
    const normalizedCare = careInstructions == null ? "" : String(careInstructions);
    if (lang === DEFAULT_LANG) {
      product.careInstructions = normalizedCare;
    } else {
      ensureLangBucket().careInstructions = normalizedCare;
    }
  }
  if (details !== undefined) {
    const normalizedDetails = normalizeArray(details);
    if (lang === DEFAULT_LANG) {
      product.details = normalizedDetails;
    } else {
      ensureLangBucket().details = normalizedDetails;
    }
  }
  if (category !== undefined) {
    let normalizedCategory =
      typeof category === "string" ? category.trim() : category;
    const shouldUnset =
      normalizedCategory === null ||
      normalizedCategory === "" ||
      (typeof normalizedCategory === "string" &&
        ["null", "undefined"].includes(normalizedCategory.toLowerCase()));

    if (shouldUnset) {
      product.category = null;
    } else {
      const categoryDoc = await resolveCategory(normalizedCategory);
      product.category = categoryDoc?._id ?? null;
    }
  }
  if (colors !== undefined) product.colors = normalizeArray(colors);
  if (sizes !== undefined) product.sizes = normalizeArray(sizes);
  if (showColors !== undefined)
    product.showColors = parseBool(showColors, true);
  if (showSizes !== undefined) product.showSizes = parseBool(showSizes, true);

  // 🔁 customAttribute güncellemesini de normalize et
  if (customAttribute !== undefined) {
    const parsedAttr = parseCustomAttributeInput(customAttribute);
    product.customAttribute = product.customAttribute || {
      title: "",
      values: [],
      show: parsedAttr.show,
    };
    product.customAttribute.show = parsedAttr.show;
    if (lang === DEFAULT_LANG) {
      product.customAttribute.title = parsedAttr.title;
      product.customAttribute.values = parsedAttr.values;
    } else {
      const bucket = ensureLangBucket();
      bucket.customAttribute = bucket.customAttribute || {};
      bucket.customAttribute.title = parsedAttr.title;
      bucket.customAttribute.values = parsedAttr.values;
    }
  }

  if (isActive !== undefined) product.isActive = parseBool(isActive, true);
  if (listedInCatalog !== undefined)
    product.listedInCatalog = parseBool(listedInCatalog, true);
  if (sku !== undefined)
    product.sku = sku ? String(sku).trim().toUpperCase() : undefined;

  // Görsel sil: only images attached to this product, and only files under
  // the products folder that no other product or set still uses.
  const removal = planProductImageRemoval(
    product.images,
    parseRemoveImageIds(removeImagePublicIds)
  );
  if (removal.removedIds.length) {
    product.images = removal.kept;
    await deleteUnsharedProductImages(removal.deletableIds, product._id);
  }

  // Yeni görseller (buffer → Cloudinary) + direct upload payload
  const newImages = await collectNewProductImages(files, body.images);
  product.images = orderProductImages(
    product.images.filter(Boolean),
    newImages,
    parseImageOrder(imageOrder)
  );

  syncDocTranslations(
    product,
    incomingTranslations,
    buildProductTrTranslation,
    applyProductTrTranslation
  );

  try {
    await assertProductStockSkusFree(product._id, body?.stockRows);
    await product.save();
  } catch (err) {
    await discardUploadedImages(newImages.uploadedPublicIds);
    throw err;
  }
  await syncProductStockRows(product._id, body?.stockRows);
  return product;
}

/** Deletes a product with its unshared image files and stock rows. */
export async function deleteProductWithAssets(product) {
  const imageIds = (product.images || [])
    .map((img) => img?.publicId)
    .filter((pid) => pid && isDeletableProductImageId(pid));
  await deleteUnsharedProductImages(imageIds, product._id);

  await StockItem.deleteMany({ ownerModel: "Product", owner: product._id });
  await product.deleteOne();
}

/**
 * Raises prices of the matched products by a percentage or a fixed amount
 * (rounded to 2 decimals, never below 0). Returns the updateMany result.
 */
export async function adjustProductPrices(filter, adjustType, numValue) {
  // --- Aggregation pipeline update ---
  const pricePipeline =
    adjustType === "percent"
      ? [
          {
            $set: {
              price: {
                $max: [
                  0,
                  {
                    $round: [
                      { $multiply: ["$price", { $add: [1, numValue / 100] }] },
                      2,
                    ],
                  },
                ],
              },
            },
          },
        ]
      : [
          {
            $set: {
              price: {
                $max: [0, { $round: [{ $add: ["$price", numValue] }, 2] }],
              },
            },
          },
        ];

  return Product.updateMany(filter, pricePipeline);
}
