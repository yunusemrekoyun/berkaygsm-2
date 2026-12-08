import { rejectFailedOptionalAuth } from "../middleware/auth.js";
import mongoose from "mongoose";
import {
  DEFAULT_LANG,
  normalizeLang,
  resolveTranslation,
} from "../utils/i18n.js";
import { buildSearchCondition } from "../utils/searchPattern.js";
import { isId, parseBool } from "../services/products/productInput.js";
import {
  MAX_LIST_LIMIT,
  findProductByIdOrSlug,
  listProductsPage,
} from "../services/products/productQueryService.js";
import {
  presentProductDetail,
  presentSavedProduct,
  stripInternalInventoryFields,
} from "../services/products/productPresenter.js";
import {
  adjustProductPrices,
  createProductFromInput,
  deleteProductWithAssets,
  updateProductFromInput,
} from "../services/products/productWriteService.js";
import {
  fetchSetsForProduct,
  resolveSetsOfDeletedProduct,
} from "../services/products/productSetUsageService.js";

export async function createProduct(req, res) {
  try {
    const lang = normalizeLang(req.query.lang || DEFAULT_LANG);
    if (lang !== DEFAULT_LANG) {
      return res.status(400).json({
        message:
          "New products must be created in the default language (tr). Please switch to TR to create the product, then edit translations in other languages.",
      });
    }
    const { name, price } = req.body;

    if (!name || price == null)
      return res
        .status(400)
        .json({ message: "Ürün adı ve fiyatı gerekli" });

    const priceNum = Number(price);
    if (!Number.isFinite(priceNum) || priceNum < 0)
      return res.status(400).json({ message: "Fiyat geçerli bir sayı olmalı" });

    const doc = await createProductFromInput({
      body: req.body,
      files: req.files,
      price: priceNum,
    });
    res.status(201).json({
      product: await presentSavedProduct(doc, lang),
    });
  } catch (err) {
    if (err?.code === 11000 && (err?.keyPattern?.sku || /sku/i.test(String(err?.message || ""))))
      return res.status(400).json({ message: "SKU zaten mevcut" });
    res.status(400).json({ message: err.message || "Oluşturma başarısız" });
  }
}

export async function listProducts(req, res) {
  try {
    const lang = normalizeLang(req.query.lang || DEFAULT_LANG);
    const page = Math.max(1, Math.floor(Number(req.query.page) || 1));
    const limit = Math.min(
      MAX_LIST_LIMIT,
      Math.max(1, Math.floor(Number(req.query.limit) || 20))
    );
    const searchCondition = buildSearchCondition(req.query.search);
    const isAdmin = Boolean(req.user?.role === "admin");
    const wantsHidden = parseBool(req.query.includeHidden, false);
    if (rejectFailedOptionalAuth(req, res, wantsHidden)) return;
    // Hidden/unlisted products are for the admin screens only.
    const includeHidden = isAdmin && wantsHidden;
    const category = req.query.category;
    const view = String(req.query.view || "").trim().toLowerCase();
    const isCardView = view === "card";

    const result = await listProductsPage({
      lang,
      page,
      limit,
      searchCondition,
      includeHidden,
      category,
      isCardView,
      isAdmin,
    });
    res.json(result);
  } catch (err) {
    if (err?.status === 404) return res.status(404).json({ message: err.message });
    res.status(500).json({ message: err.message || "Listeleme başarısız" });
  }
}

export async function getProduct(req, res) {
  try {
    const lang = normalizeLang(req.query.lang || DEFAULT_LANG);
    const { idOrSlug } = req.params;
    const isAdmin = Boolean(req.user?.role === "admin");

    const product = await findProductByIdOrSlug(idOrSlug, {
      populate: "category",
    });

    if (!product) return res.status(404).json({ message: "Ürün bulunamadı" });
    // includeHidden is honoured for admins only, who see every product anyway.
    if (!isAdmin && (!product.isActive || !product.listedInCatalog)) {
      if (rejectFailedOptionalAuth(req, res, true)) return;
      return res.status(404).json({ message: "Ürün bulunamadı" });
    }
    const presented = await presentProductDetail(product, lang);
    res.json({ product: isAdmin ? presented : stripInternalInventoryFields(presented) });
  } catch (err) {
    res.status(500).json({ message: err.message || "Getirme başarısız" });
  }
}

export async function updateProduct(req, res) {
  try {
    const lang = normalizeLang(req.query.lang || DEFAULT_LANG);
    const { idOrSlug } = req.params;
    const product = await findProductByIdOrSlug(idOrSlug);
    if (!product) return res.status(404).json({ message: "Ürün bulunamadı" });

    const { price } = req.body;
    if (price !== undefined) {
      const n = Number(price);
      if (!Number.isFinite(n) || n < 0)
        return res
          .status(400)
          .json({ message: "Fiyat geçerli bir sayı olmalı" });
    }

    await updateProductFromInput(product, {
      body: req.body,
      files: req.files,
      lang,
    });
    res.json({ product: await presentSavedProduct(product, lang) });
  } catch (err) {
    if (err?.code === 11000 && (err?.keyPattern?.sku || /sku/i.test(String(err?.message || ""))))
      return res.status(400).json({ message: "SKU zaten mevcut" });
    res.status(400).json({ message: err.message || "Güncelleme başarısız" });
  }
}

export async function deleteProduct(req, res) {
  try {
    const { idOrSlug } = req.params;
    const product = await findProductByIdOrSlug(idOrSlug);
    if (!product)
      return res.status(404).json({ message: "Ürün bulunamadı" });

    const setActionRaw = req.query.setAction;
    const setAction = setActionRaw
      ? String(setActionRaw).trim().toLowerCase()
      : null;

    const relatedSets = await fetchSetsForProduct(product._id);
    let responseMeta = {};

    if (relatedSets.length) {
      if (!setAction) {
        return res.status(409).json({
          message: "Ürün bazı setlerde kullanılıyor.",
          requiresResolution: true,
          sets: relatedSets,
        });
      }

      if (!["delete_sets", "detach"].includes(setAction)) {
        return res
          .status(400)
          .json({ message: "Geçersiz setAction parametresi" });
      }

      responseMeta = await resolveSetsOfDeletedProduct(
        product,
        relatedSets,
        setAction
      );
    }

    await deleteProductWithAssets(product);
    res.json({ ok: true, ...responseMeta });
  } catch (err) {
    res.status(500).json({ message: err.message || "Silme başarısız" });
  }
}

export async function bulkUpdatePrice(req, res) {
  try {
    const { scope, categoryIds, productIds, adjustType, value } = req.body;

    // --- Validation ---
    if (!["all", "category", "product"].includes(scope)) {
      return res.status(400).json({ message: "Geçersiz kapsam (scope)" });
    }
    if (!["percent", "fixed"].includes(adjustType)) {
      return res.status(400).json({ message: "Geçersiz zam türü (adjustType)" });
    }
    const numValue = Number(value);
    if (!Number.isFinite(numValue) || numValue <= 0) {
      return res.status(400).json({ message: "Zam değeri sıfırdan büyük bir sayı olmalı" });
    }
    if (adjustType === "percent" && numValue > 1000) {
      return res.status(400).json({ message: "Yüzdelik zam 1000'i geçemez" });
    }

    // --- Build filter ---
    let filter = {};
    if (scope === "category") {
      if (!Array.isArray(categoryIds) || categoryIds.length === 0) {
        return res.status(400).json({ message: "Kategori seçilmedi" });
      }
      const validIds = categoryIds.filter((id) => isId(String(id)));
      if (!validIds.length) {
        return res.status(400).json({ message: "Geçersiz kategori ID'si" });
      }
      filter = { category: { $in: validIds.map((id) => new mongoose.Types.ObjectId(String(id))) } };
    } else if (scope === "product") {
      if (!Array.isArray(productIds) || productIds.length === 0) {
        return res.status(400).json({ message: "Ürün seçilmedi" });
      }
      const validIds = productIds.filter((id) => isId(String(id)));
      if (!validIds.length) {
        return res.status(400).json({ message: "Geçersiz ürün ID'si" });
      }
      filter = { _id: { $in: validIds.map((id) => new mongoose.Types.ObjectId(String(id))) } };
    }

    const result = await adjustProductPrices(filter, adjustType, numValue);

    return res.json({
      ok: true,
      updated: result.modifiedCount,
      message: `${result.modifiedCount} ürünün fiyatı güncellendi`,
    });
  } catch (err) {
    res.status(500).json({ message: err.message || "Fiyat güncellenemedi" });
  }
}

export async function listProductSets(req, res) {
  try {
    const lang = normalizeLang(req.query.lang || DEFAULT_LANG);
    const { idOrSlug } = req.params;
    const product = await findProductByIdOrSlug(idOrSlug);
    if (!product)
      return res.status(404).json({ message: "Ürün bulunamadı" });

    const sets = await fetchSetsForProduct(product._id);
    const localizedProduct = resolveTranslation(product, lang);
    res.json({
      product: {
        id: product._id.toString(),
        name: localizedProduct.name,
        slug: localizedProduct.slug,
      },
      sets,
    });
  } catch (err) {
    res.status(500).json({ message: err.message || "Setler alınamadı" });
  }
}
