/**
 * Stock bookkeeping for orders: reserving, deducting and restoring StockItem
 * quantities, and validating that a cart fits into the tracked stock.
 */
import mongoose from "mongoose";
import StockItem from "../../models/StockItem.js";
import { expireCatalogAfterStockChange } from "../storefrontCache.js";
import { maybeCreateLowStockNotification } from "../adminNotificationService.js";
import { buildOrderStockUsageEntries } from "../../utils/orderAccounting.js";
import {
  buildProductStockComboKey,
  decodeVariantKey,
  fail,
  makeVariantKey,
  variantKeyOf,
} from "./orderCommon.js";
import { ensureProductLoaded } from "./orderCartInput.js";

export function buildStockUsageSnapshot(stockUsage = new Map()) {
  return Array.from(stockUsage.values()).map((usage) => {
    const variant = decodeVariantKey(usage.variantKey);
    return {
      stockItemId: usage.stockItemId || null,
      productId: usage.productId,
      color: variant.color,
      size: variant.size,
      attribute: variant.attribute,
      qty: usage.qty,
      source: usage.source || "product",
      sku: usage.sku || "",
      previousQtyOnHand:
        Number.isFinite(Number(usage.previousQtyOnHand))
          ? Number(usage.previousQtyOnHand)
          : null,
      remainingQtyOnHand:
        Number.isFinite(Number(usage.remainingQtyOnHand))
          ? Number(usage.remainingQtyOnHand)
          : null,
      productName: usage.productName || "",
      image: usage.image || "",
    };
  });
}

export function buildPreparedStockUsageEntries(prepared = {}) {
  const {
    catalogNeedMap,
    setNeedMap,
    productMap,
  } = prepared;

  const entries = new Map();

  function pushEntry(productId, variantKey, qty, source) {
    const pid = String(productId || "").trim();
    const amount = Math.max(0, Math.floor(Number(qty || 0) || 0));
    const key = String(variantKey || "").trim();
    if (!pid || !key || amount <= 0) return;

    const entryKey = `${pid}::${key}`;
    const variant = decodeVariantKey(key);
    const product = productMap?.get(pid) || null;
    const current = entries.get(entryKey) || {
      productId: pid,
      color: variant.color,
      size: variant.size,
      attribute: variant.attribute,
      qty: 0,
      source: source === "set_selection" ? "set_selection" : "product",
      productName: product?.name || "",
      image: product?.images?.[0]?.url || "",
    };

    current.qty += amount;
    if (source === "set_selection") current.source = "set_selection";
    entries.set(entryKey, current);
  }

  for (const [pid, variants] of catalogNeedMap?.entries?.() || []) {
    for (const [vkey, entry] of variants.entries()) {
      const index = Number(entry?.index);
      if (!Number.isFinite(index) || index < 0) continue;
      pushEntry(pid, vkey, entry?.qty, "product");
    }
  }

  for (const [pid, variants] of setNeedMap?.entries?.() || []) {
    for (const [vkey, qty] of variants.entries()) {
      pushEntry(pid, vkey, qty, "set_selection");
    }
  }

  return Array.from(entries.values());
}

export async function restoreStockUsageSnapshot(stockEntries = [], session = null) {
  const normalizedEntries = Array.isArray(stockEntries) ? stockEntries : [];
  if (!normalizedEntries.length) return;

  const ops = normalizedEntries
    .map((entry) => {
      const productId = String(entry?.productId || "").trim();
      if (!mongoose.Types.ObjectId.isValid(productId)) return null;
      const variant = {
        color: entry?.color ?? entry?.variant?.color ?? null,
        size: entry?.size ?? entry?.variant?.size ?? null,
        attribute: entry?.attribute ?? entry?.variant?.attribute ?? null,
      };
      const qty = Math.max(1, Math.floor(Number(entry?.qty || 0) || 0));
      if (qty <= 0) return null;

      return {
        updateOne: {
          filter: {
            ownerModel: "Product",
            owner: new mongoose.Types.ObjectId(productId),
            comboKey: buildProductStockComboKey(variant),
          },
          update: {
            $setOnInsert: {
              ownerModel: "Product",
              owner: new mongoose.Types.ObjectId(productId),
              comboKey: buildProductStockComboKey(variant),
            },
            $set: {
              color: variant.color,
              size: variant.size,
              attributeValue: variant.attribute,
              isActive: true,
            },
            $inc: { qtyOnHand: qty },
          },
          upsert: true,
        },
      };
    })
    .filter(Boolean);

  if (!ops.length) return;
  await StockItem.bulkWrite(ops, { ordered: false, ...(session ? { session } : {}) });
  expireCatalogAfterStockChange(session);
}

export async function applyOrderStockAccounting(order, options = {}) {
  const session = options.session || null;
  const strictMissingStock = options.strictMissingStock === true;
  const stockEntries = Array.isArray(options.stockEntries)
    ? options.stockEntries
    : buildOrderStockUsageEntries(order);
  if (!stockEntries.length) {
    return { applied: false, stockEntries: [] };
  }

  const productIds = Array.from(
    new Set(
      stockEntries
        .map((entry) => String(entry?.productId || "").trim())
        .filter((id) => mongoose.Types.ObjectId.isValid(id))
    )
  );

  if (!productIds.length) {
    return { applied: false, stockEntries: [] };
  }

  const stockRowsQuery = StockItem.find({
    ownerModel: "Product",
    owner: { $in: productIds },
    isActive: true,
  }).lean();
  if (session) stockRowsQuery.session(session);
  const stockRows = await stockRowsQuery;

  const buckets = new Map();
  stockRows.forEach((row) => {
    const ownerId = String(row.owner || "");
    if (!ownerId) return;
    if (!buckets.has(ownerId)) {
      buckets.set(ownerId, { rows: [], itemMap: new Map() });
    }
    const bucket = buckets.get(ownerId);
    bucket.rows.push(row);
    bucket.itemMap.set(variantKeyOf(row), row);
  });

  const appliedUsage = [];

  for (const entry of stockEntries) {
    const productId = String(entry?.productId || "").trim();
    if (!mongoose.Types.ObjectId.isValid(productId)) continue;

    const qty = Math.max(1, Math.floor(Number(entry?.qty || 0) || 0));
    if (qty <= 0) continue;

    const variant = {
      color: entry?.color ?? entry?.variant?.color ?? null,
      size: entry?.size ?? entry?.variant?.size ?? null,
      attribute: entry?.attribute ?? entry?.variant?.attribute ?? null,
    };
    const variantKey = makeVariantKey(variant);
    const bucket = buckets.get(productId);

    if (!bucket || bucket.rows.length === 0) {
      if (entry?.source === "set_selection" || strictMissingStock) {
        fail(
          409,
          entry?.source === "set_selection"
            ? "Set seçimi için stok satırı bulunamadı"
            : "Ürün için stok kaydı bulunamadı",
          {
            productId,
            variant,
          }
        );
      }
      continue;
    }

    const previousRow = bucket.itemMap.get(variantKey) || null;
    if (!previousRow) {
      fail(409, "Sipariş varyantı için stok satırı bulunamadı", {
        productId,
        variant,
      });
    }

    const updateQuery = StockItem.findOneAndUpdate(
      { _id: previousRow._id, qtyOnHand: { $gte: qty } },
      { $inc: { qtyOnHand: -qty } },
      { new: true }
    );
    if (session) updateQuery.session(session);
    const nextRow = await updateQuery.lean();

    if (!nextRow) {
      fail(409, "Yetersiz stok", {
        productId,
        variant,
        requested: qty,
      });
    }

    bucket.itemMap.set(variantKey, nextRow);
    appliedUsage.push({
      stockItemId: nextRow._id,
      productId,
      color: variant.color,
      size: variant.size,
      attribute: variant.attribute,
      qty,
      source: entry?.source || "product",
      sku: nextRow.sku || "",
      previousQtyOnHand:
        Number.isFinite(Number(previousRow?.qtyOnHand))
          ? Number(previousRow.qtyOnHand)
          : null,
      remainingQtyOnHand:
        Number.isFinite(Number(nextRow?.qtyOnHand))
          ? Number(nextRow.qtyOnHand)
          : null,
      productName: entry?.productName || "",
      image: entry?.image || "",
    });

    await maybeCreateLowStockNotification({
      ownerModel: "Product",
      owner: productId,
      stockItemId: nextRow._id,
      comboKey: nextRow.comboKey,
      color: nextRow.color,
      size: nextRow.size,
      attributeValue: nextRow.attributeValue,
      previousQty: previousRow?.qtyOnHand,
      qtyOnHand: nextRow.qtyOnHand,
      productName: entry?.productName || "",
      image: entry?.image || "",
      session,
    });
  }

  if (appliedUsage.length) expireCatalogAfterStockChange(session);
  return {
    applied: appliedUsage.length > 0,
    stockEntries: appliedUsage,
  };
}

export async function reservePreparedStock(prepared, options = {}) {
  const stockEntries = buildPreparedStockUsageEntries(prepared);
  if (!stockEntries.length) {
    return { applied: false, stockEntries: [] };
  }

  return applyOrderStockAccounting(
    {},
    {
      session: options.session || null,
      stockEntries,
      strictMissingStock: true,
    }
  );
}

/**
 * Deducts stock entries one by one without failing on a short row. Used when a
 * paid order must be created even though its reservation was already given
 * back (late payment). Returns what was actually deducted (for the order's
 * accounting, so a cancellation restores only that) and what was missing.
 */
export async function deductStockEntriesBestEffort(stockEntries = [], options = {}) {
  const session = options.session || null;
  const applied = [];
  const shortfall = [];

  for (const entry of Array.isArray(stockEntries) ? stockEntries : []) {
    const productId = String(entry?.productId || "").trim();
    const requested = Math.max(0, Math.floor(Number(entry?.qty || 0) || 0));
    if (!mongoose.Types.ObjectId.isValid(productId) || requested <= 0) continue;

    const variant = {
      color: entry?.color ?? entry?.variant?.color ?? null,
      size: entry?.size ?? entry?.variant?.size ?? null,
      attribute: entry?.attribute ?? entry?.variant?.attribute ?? null,
    };
    const variantKey = makeVariantKey(variant);
    const rowsQuery = StockItem.find({
      ownerModel: "Product",
      owner: productId,
      isActive: true,
    });
    if (session) rowsQuery.session(session);
    const rows = await rowsQuery.lean();
    const row = rows.find((candidate) => variantKeyOf(candidate) === variantKey) || null;

    let deducted = 0;
    let nextRow = null;
    if (row) {
      // Take the full amount if possible, otherwise whatever is left.
      for (let attempt = 0; attempt < 3 && !nextRow; attempt += 1) {
        const currentQuery = StockItem.findById(row._id);
        if (session) currentQuery.session(session);
        const current = await currentQuery.lean();
        const available = Math.max(0, Math.floor(Number(current?.qtyOnHand || 0) || 0));
        const take = Math.min(available, requested);
        if (take <= 0) break;
        const updateQuery = StockItem.findOneAndUpdate(
          { _id: row._id, qtyOnHand: { $gte: take } },
          { $inc: { qtyOnHand: -take } },
          { new: true }
        );
        if (session) updateQuery.session(session);
        nextRow = await updateQuery.lean();
        if (nextRow) deducted = take;
      }
    }

    if (deducted > 0) {
      applied.push({
        stockItemId: nextRow._id,
        productId,
        color: variant.color,
        size: variant.size,
        attribute: variant.attribute,
        qty: deducted,
        source: entry?.source || "product",
        sku: nextRow.sku || "",
        previousQtyOnHand: Number(nextRow.qtyOnHand) + deducted,
        remainingQtyOnHand: Number(nextRow.qtyOnHand),
        productName: entry?.productName || "",
        image: entry?.image || "",
      });
    }
    if (deducted < requested) {
      shortfall.push({
        productId,
        productName: entry?.productName || "",
        ...variant,
        requested,
        deducted,
        missing: requested - deducted,
      });
    }
  }

  if (applied.length) expireCatalogAfterStockChange(session);
  return { stockEntries: applied, shortfall };
}

export async function releaseReservedStock(stockEntries = [], options = {}) {
  return restoreStockUsageSnapshot(stockEntries, options.session || null);
}

export async function hydrateMissingProductStockBuckets(
  productStockMap,
  productIds = []
) {
  if (!Array.isArray(productIds) || !productIds.length) return;
  const targetMap =
    productStockMap instanceof Map ? productStockMap : new Map();

  const missing = Array.from(
    new Set(
      productIds
        .map((id) => String(id || "").trim())
        .filter(Boolean)
        .filter((id) => !targetMap.has(id))
    )
  ).filter((id) => mongoose.Types.ObjectId.isValid(id));

  if (!missing.length) return;

  const rows = await StockItem.find({
    ownerModel: "Product",
    owner: { $in: missing },
    isActive: true,
  }).lean();

  rows.forEach((row) => {
    const owner = String(row.owner || "");
    if (!owner) return;
    if (!targetMap.has(owner)) {
      targetMap.set(owner, {
        items: [],
        itemMap: new Map(),
      });
    }
    const bucket = targetMap.get(owner);
    bucket.items.push(row);
    bucket.itemMap.set(variantKeyOf(row), row);
  });
}

export function buildReservedStockEntryMap(stockEntries = []) {
  const reservedMap = new Map();

  for (const entry of Array.isArray(stockEntries) ? stockEntries : []) {
    const productId = String(entry?.productId || "").trim();
    if (!productId) continue;

    const variantKey = makeVariantKey({
      color: entry?.color ?? entry?.variant?.color ?? null,
      size: entry?.size ?? entry?.variant?.size ?? null,
      attribute: entry?.attribute ?? entry?.variant?.attribute ?? null,
    });
    const reservedQty = Math.max(
      0,
      Math.floor(Number(entry?.qty || 0) || 0)
    );
    if (!variantKey || reservedQty <= 0) continue;

    const key = `${productId}::${variantKey}`;
    reservedMap.set(key, (reservedMap.get(key) || 0) + reservedQty);
  }

  return reservedMap;
}

function mergeVariantNeed(targetMap, productId, variantKey, qty, source) {
  const pid = String(productId || "").trim();
  const key = String(variantKey || "").trim();
  const amount = Math.max(0, Number(qty || 0));
  if (!pid || !key || amount <= 0) return;

  if (!targetMap.has(pid)) targetMap.set(pid, new Map());
  const bucket = targetMap.get(pid);
  const current = bucket.get(key) || {
    totalQty: 0,
    directQty: 0,
    setQty: 0,
  };
  current.totalQty += amount;
  if (source === "set") current.setQty += amount;
  else current.directQty += amount;
  bucket.set(key, current);
}

export async function validateCombinedTrackedStock({
  productMap,
  productStockMap,
  catalogNeedMap,
  setNeedMap,
  reservedStockEntries = [],
}) {
  const combinedNeedMap = new Map();
  const reservedStockMap = buildReservedStockEntryMap(reservedStockEntries);

  for (const [pid, variants] of catalogNeedMap.entries()) {
    for (const [vkey, entry] of variants.entries()) {
      mergeVariantNeed(combinedNeedMap, pid, vkey, entry?.qty, "product");
    }
  }

  for (const [pid, variants] of setNeedMap.entries()) {
    for (const [vkey, qty] of variants.entries()) {
      mergeVariantNeed(combinedNeedMap, pid, vkey, qty, "set");
    }
  }

  for (const [pid, variants] of combinedNeedMap.entries()) {
    const prod = await ensureProductLoaded(productMap, pid);
    if (!prod) {
      fail(400, "Stok doğrulaması için ürün bulunamadı", { productId: pid });
    }

    const inventory = Array.isArray(prod.inventory) ? prod.inventory : [];
    const stockBucket = productStockMap?.get(pid) || null;

    for (const [variantKey, requirement] of variants.entries()) {
      const stockDoc = stockBucket?.itemMap?.get(variantKey) || null;
      const inventoryRow =
        inventory.find((row) => variantKeyOf(row) === variantKey) || null;

      if (!stockDoc && !inventoryRow) {
        fail(400, "Ürün için varyant bulunamadı", {
          productId: pid,
          variant: decodeVariantKey(variantKey),
        });
      }

      const available = stockDoc
        ? Math.max(0, Math.floor(Number(stockDoc.qtyOnHand || 0) || 0))
        : Math.max(
            0,
            Math.floor(
              Number(
                inventoryRow?.stockCatalog ??
                  inventoryRow?.stock ??
                inventoryRow?.qtyOnHand ??
                  0
              ) || 0
            )
          );
      const reserved = reservedStockMap.get(`${pid}::${variantKey}`) || 0;
      const effectiveAvailable = available + reserved;

      if (effectiveAvailable < requirement.totalQty) {
        const hasDirect = requirement.directQty > 0;
        const hasSet = requirement.setQty > 0;
        const message =
          hasDirect && hasSet
            ? "Ürün ve set toplamı için yeterli stok yok"
            : hasSet
              ? "Seçim için yetersiz stok"
              : "Ürün için yeterli stok yok";

        fail(400, message, {
          code: "INSUFFICIENT_STOCK",
          productId: pid,
          variant: decodeVariantKey(variantKey),
          needed: requirement.totalQty,
          available: effectiveAvailable,
          availableNow: available,
          reserved,
          directQty: requirement.directQty,
          setQty: requirement.setQty,
        });
      }
    }
  }
}
