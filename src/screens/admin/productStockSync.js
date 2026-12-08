// Saves a product's stock rows from the admin product form.
import { stocksApi } from "../../api/stocks";

const stockLineKey = (line) =>
  [line?.color ?? "", line?.size ?? "", line?.attributeValue ?? ""].join("||");

/**
 * originalInventory: stok formunun açıldığı andaki miktarlar. Sunucu yalnızca
 * farkı uygular; bu sırada siparişlerin/ödeme rezervasyonlarının düştüğü
 * adetler ezilmez.
 */
export const normalizeStockLines = (stockLines = [], originalInventory = null) => {
  if (!Array.isArray(stockLines)) return [];
  const originalMap = new Map();
  (Array.isArray(originalInventory) ? originalInventory : []).forEach((item) => {
    originalMap.set(stockLineKey(item), Number(item?.stock) || 0);
  });
  const map = new Map();
  stockLines.forEach((line) => {
    const key = [
      line?.color ?? "",
      line?.size ?? "",
      line?.attributeValue ?? "",
    ].join("||");
    if (map.has(key)) return;
    map.set(key, {
      color: line?.color ?? null,
      size: line?.size ?? null,
      attributeValue: line?.attributeValue ?? null,
      qtyOnHand: Number(line?.qtyOnHand) || 0,
      sku: line?.sku,
      note: line?.note,
      isActive: line?.isActive,
      ...(originalMap.has(key) ? { originalQtyOnHand: originalMap.get(key) } : {}),
    });
  });
  return Array.from(map.values());
};

export const syncProductStocks = async (
  ownerId,
  stockLines = [],
  originalInventory = null,
  { api = stocksApi } = {}
) => {
  if (!ownerId || !Array.isArray(stockLines)) {
    return { ok: true, count: 0, recovered: false };
  }

  const normalized = normalizeStockLines(stockLines, originalInventory);

  let replaceError = null;
  try {
    await api.replace({
      ownerModel: "Product",
      owner: ownerId,
      items: normalized,
    });
  } catch (err) {
    // The server answered and refused (validation, SKU clash, server error):
    // the stock was not saved, so the caller must show a warning. Only a
    // request that never got an answer falls through to the check below.
    if (Number(err?.status) > 0) throw err;
    replaceError = err;
  }

  const verify = await api
    .listByOwner("Product", ownerId)
    .catch(() => null);
  const existing = Array.isArray(verify?.items)
    ? verify.items
    : Array.isArray(verify?.stocks)
    ? verify.stocks
    : [];
  // Rows exist but the save itself never got an answer: we cannot tell
  // whether it was applied, so report it instead of claiming success.
  if (replaceError && existing.length) throw replaceError;
  if (existing.length || normalized.length === 0) {
    return { ok: true, count: existing.length, recovered: false };
  }

  for (const line of normalized) {
    await api.upsert(
      api.helpers.forProduct({
        owner: ownerId,
        color: line.color,
        size: line.size,
        attributeValue: line.attributeValue,
        qtyOnHand: Number(line.qtyOnHand || 0),
        sku: line.sku || undefined,
        note: line.note || "",
        isActive: line.isActive !== false,
        mode: "set",
      })
    );
  }

  return { ok: true, count: normalized.length, recovered: true };
};
