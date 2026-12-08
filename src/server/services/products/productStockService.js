// Product stock rows (StockItem documents) sent with the product form.
import StockItem from "../../models/StockItem.js";
import { runInMongoTransaction } from "../../db/transaction.js";
import { maybeCreateLowStockNotification } from "../adminNotificationService.js";

function normKey(value) {
  if (value === undefined || value === null) return "";
  return String(value).trim().toLowerCase();
}

function buildProductComboKey(row = {}) {
  return `p|${normKey(row.color)}|${normKey(row.size)}|${normKey(
    row.attributeValue
  )}`;
}

export function parseStockRows(raw) {
  if (raw === undefined) {
    return { provided: false, valid: true, explicitEmpty: false, rows: [] };
  }

  if (Array.isArray(raw)) {
    if (!raw.length) {
      return { provided: true, valid: true, explicitEmpty: true, rows: [] };
    }
    if (raw.every((entry) => entry && typeof entry === "object")) {
      return {
        provided: true,
        valid: true,
        explicitEmpty: false,
        rows: raw,
      };
    }

    const parsedItems = [];
    for (const entry of raw) {
      if (typeof entry !== "string") {
        return { provided: true, valid: false, explicitEmpty: false, rows: [] };
      }
      try {
        const parsed = JSON.parse(entry);
        if (Array.isArray(parsed)) {
          parsedItems.push(...parsed);
          continue;
        }
        if (parsed && typeof parsed === "object") {
          parsedItems.push(parsed);
          continue;
        }
        return { provided: true, valid: false, explicitEmpty: false, rows: [] };
      } catch {
        return { provided: true, valid: false, explicitEmpty: false, rows: [] };
      }
    }

    return {
      provided: true,
      valid: true,
      explicitEmpty: parsedItems.length === 0,
      rows: parsedItems,
    };
  }

  if (typeof raw === "string") {
    let current = raw;
    for (let i = 0; i < 2; i += 1) {
      try {
        const parsed = JSON.parse(current);
        if (Array.isArray(parsed)) {
          return {
            provided: true,
            valid: true,
            explicitEmpty: parsed.length === 0,
            rows: parsed,
          };
        }
        if (typeof parsed === "string") {
          current = parsed;
          continue;
        }
        return { provided: true, valid: false, explicitEmpty: false, rows: [] };
      } catch {
        return { provided: true, valid: false, explicitEmpty: false, rows: [] };
      }
    }
  }

  return { provided: true, valid: false, explicitEmpty: false, rows: [] };
}

function stockError(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

function finiteQty(value) {
  if (value === undefined || value === null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? Math.floor(n) : null;
}

/**
 * Normalizes submitted product stock rows into StockItem documents (one per
 * comboKey). `originalQtyOnHand` is the quantity the admin form loaded; when
 * present the save applies only the difference, so units taken meanwhile by
 * orders or payment reservations are not overwritten.
 */
export function buildProductStockDocs(productId, rows = []) {
  const seen = new Set();
  const docs = [];
  (Array.isArray(rows) ? rows : []).forEach((row) => {
    const qtyValue = row?.qtyOnHand ?? row?.stock ?? row?.quantity ?? 0;
    const doc = {
      ownerModel: "Product",
      owner: productId,
      color: row?.color ?? null,
      size: row?.size ?? null,
      attributeValue: row?.attributeValue ?? null,
      qtyOnHand: Math.max(0, Math.floor(Number(qtyValue) || 0)),
      sku: row?.sku ? String(row.sku).trim().toUpperCase() : undefined,
      isActive: row?.isActive === undefined ? true : !!row.isActive,
      note: row?.note ?? "",
    };
    const comboKey = buildProductComboKey(doc);
    if (!comboKey || seen.has(comboKey)) return;
    seen.add(comboKey);
    const originalQty = finiteQty(row?.originalQtyOnHand);
    docs.push({
      ...doc,
      comboKey,
      ...(originalQty === null ? {} : { originalQtyOnHand: Math.max(0, originalQty) }),
    });
  });
  return docs;
}

/**
 * Rejects SKUs that repeat inside the submitted rows or already belong to
 * another owner, before anything is written (400 with a Turkish message).
 */
export async function assertProductStockSkusFree(productId, rawRows) {
  const parsed = parseStockRows(rawRows);
  if (!parsed.provided || !parsed.valid || parsed.explicitEmpty) return;
  const docs = buildProductStockDocs(productId, parsed.rows);
  const skus = docs.map((doc) => doc.sku).filter(Boolean);
  const seen = new Set();
  for (const sku of skus) {
    if (seen.has(sku)) throw stockError(`SKU birden fazla satırda kullanılıyor: ${sku}`);
    seen.add(sku);
  }
  if (!skus.length) return;
  const clash = await StockItem.findOne({
    sku: { $in: skus },
    owner: { $ne: productId },
  })
    .select("sku")
    .lean();
  if (clash) throw stockError(`SKU zaten kullanılıyor: ${clash.sku}`);
}

function withSession(session) {
  return session ? { session } : {};
}

/**
 * Writes the product's stock rows in one transaction: existing combos are
 * updated in place (by delta when the form's original quantity is known),
 * new combos are inserted and combos no longer submitted are removed. On any
 * error nothing changes (with transactions) and the old rows stay.
 */
async function writeProductStockDocs(productId, docs) {
  return runInMongoTransaction(async (session) => {
    const existingQuery = StockItem.find({ ownerModel: "Product", owner: productId });
    if (session) existingQuery.session(session);
    const existing = await existingQuery.lean();
    const existingByKey = new Map(existing.map((row) => [String(row.comboKey || ""), row]));

    const updates = [];
    const inserts = [];
    for (const doc of docs) {
      const { originalQtyOnHand, qtyOnHand, comboKey, ...meta } = doc;
      const current = existingByKey.get(comboKey);
      if (!current) {
        const { sku, ...rest } = { ...meta, comboKey, qtyOnHand };
        inserts.push(sku ? { ...rest, sku } : rest);
        continue;
      }
      const $set = {
        color: meta.color,
        size: meta.size,
        attributeValue: meta.attributeValue,
        isActive: meta.isActive,
        note: meta.note,
      };
      if (meta.sku) $set.sku = meta.sku;
      const update = { $set };
      if (originalQtyOnHand === undefined) {
        $set.qtyOnHand = qtyOnHand;
      } else {
        const delta = qtyOnHand - originalQtyOnHand;
        if (delta !== 0) {
          const currentQty = Math.max(0, Number(current.qtyOnHand) || 0);
          // Never below zero: a decrease larger than what is left empties the row.
          if (currentQty + delta < 0) $set.qtyOnHand = 0;
          else update.$inc = { qtyOnHand: delta };
        }
      }
      updates.push({ updateOne: { filter: { _id: current._id }, update } });
    }

    if (updates.length) {
      await StockItem.bulkWrite(updates, { ordered: true, ...withSession(session) });
    }
    if (inserts.length) {
      await StockItem.insertMany(inserts, { ordered: true, ...withSession(session) });
    }
    await StockItem.deleteMany(
      {
        ownerModel: "Product",
        owner: productId,
        comboKey: { $nin: docs.map((doc) => doc.comboKey) },
      },
      withSession(session)
    );

    const latestQuery = StockItem.find({ ownerModel: "Product", owner: productId });
    if (session) latestQuery.session(session);
    const latest = await latestQuery.lean();
    return { existing, latest };
  });
}

export async function syncProductStockRows(productId, rawRows) {
  const parsed = parseStockRows(rawRows);
  if (!parsed.provided) return { ok: true, count: 0, touched: false };
  if (!parsed.valid) {
    throw stockError("Stok satırları okunamadı");
  }
  if (parsed.explicitEmpty) {
    await StockItem.deleteMany({ ownerModel: "Product", owner: productId });
    return { ok: true, count: 0, touched: true };
  }

  const rows = parsed.rows;
  if (!rows.length) return { ok: true, count: 0, touched: true };

  const docs = buildProductStockDocs(productId, rows);
  if (!docs.length) return { ok: true, count: 0 };

  await assertProductStockSkusFree(productId, rows);

  let written;
  try {
    written = await writeProductStockDocs(productId, docs);
  } catch (err) {
    if (err?.code === 11000) {
      throw stockError(
        err?.keyPattern?.sku || /sku/i.test(String(err?.message || ""))
          ? "SKU zaten kullanılıyor"
          : "Stok satırı zaten mevcut"
      );
    }
    throw err;
  }

  const prevQtyMap = new Map(
    written.existing.map((row) => [String(row.comboKey || ""), row.qtyOnHand])
  );

  // Low-stock notification — sipariş dışı stok güncellemelerinde de tetiklensin
  const notifications = written.latest.map((row) =>
    maybeCreateLowStockNotification({
      ownerModel: "Product",
      owner: productId,
      stockItemId: row._id,
      comboKey: row.comboKey,
      color: row.color,
      size: row.size,
      attributeValue: row.attributeValue,
      previousQty: prevQtyMap.get(String(row.comboKey || "")) ?? NaN,
      qtyOnHand: row.qtyOnHand,
    })
  );
  await Promise.allSettled(notifications);

  return {
    ok: true,
    count: written.latest.length,
  };
}
