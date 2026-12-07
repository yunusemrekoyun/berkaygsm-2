// Product stock rows (StockItem documents) sent with the product form.
import StockItem from "../../models/StockItem.js";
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

export async function syncProductStockRows(productId, rawRows) {
  const parsed = parseStockRows(rawRows);
  if (!parsed.provided) return { ok: true, count: 0, touched: false };
  if (!parsed.valid) {
    throw new Error("Stok satırları okunamadı");
  }
  if (parsed.explicitEmpty) {
    await StockItem.deleteMany({ ownerModel: "Product", owner: productId });
    return { ok: true, count: 0, touched: true };
  }

  const rows = parsed.rows;
  if (!rows.length) return { ok: true, count: 0, touched: true };

  const seen = new Set();
  const docs = [];
  rows.forEach((row) => {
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
    docs.push({ ...doc, comboKey });
  });

  if (!docs.length) return { ok: true, count: 0 };

  // Mevcut stokları önceden al — low-stock notification için gerekli
  const existingItems = await StockItem.find(
    { ownerModel: "Product", owner: productId },
    { comboKey: 1, qtyOnHand: 1 }
  ).lean();
  const prevQtyMap = new Map(existingItems.map((s) => [s.comboKey, s.qtyOnHand]));

  await StockItem.deleteMany({ ownerModel: "Product", owner: productId });
  const inserted = await StockItem.insertMany(docs, { ordered: false });

  // Low-stock notification — sipariş dışı stok güncellemelerinde de tetiklensin
  const notifications = docs.map((doc) =>
    maybeCreateLowStockNotification({
      ownerModel: "Product",
      owner: productId,
      comboKey: doc.comboKey,
      color: doc.color,
      size: doc.size,
      attributeValue: doc.attributeValue,
      previousQty: prevQtyMap.get(doc.comboKey) ?? NaN,
      qtyOnHand: doc.qtyOnHand,
    })
  );
  await Promise.allSettled(notifications);

  return {
    ok: true,
    count: Array.isArray(inserted) ? inserted.length : 0,
  };
}
