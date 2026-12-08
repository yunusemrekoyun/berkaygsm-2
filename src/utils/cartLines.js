// Pure cart line helpers shared by CartProvider and the product page.
// Variant values (color / model / attribute) are compared trimmed and
// lowercased, the same way the server builds its stock keys, so two
// spellings of one variant ("iPhone 13 Pro" / "iphone 13 pro") are one line
// with one stock limit.

export function normalizeVariantValue(value) {
  if (value === undefined || value === null) return null;
  const trimmed = String(value).trim();
  return trimmed ? trimmed.toLowerCase() : null;
}

export function normalizeQty(value, fallback = 1) {
  const qty = Number(value);
  if (!Number.isFinite(qty)) return fallback;
  return Math.max(1, Math.floor(qty));
}

export function normalizeStockLimit(value) {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return null;
  return Math.max(0, Math.floor(amount));
}

/** Unique values, compared case-insensitively; the first spelling wins. */
export function mergeVariantValues(...lists) {
  const map = new Map();
  lists.flat().forEach((value) => {
    const key = normalizeVariantValue(value);
    if (key && !map.has(key)) map.set(key, String(value).trim());
  });
  return Array.from(map.values());
}

export function findInventoryRow(inventory, { color, size, attribute } = {}) {
  return (Array.isArray(inventory) ? inventory : []).find(
    (item) =>
      normalizeVariantValue(item?.color) === normalizeVariantValue(color) &&
      normalizeVariantValue(item?.size) === normalizeVariantValue(size) &&
      normalizeVariantValue(item?.attributeValue) ===
        normalizeVariantValue(attribute)
  );
}

/**
 * Initial selection for a product page: the first inventory row that has
 * stock (mapped back to the listed option values), otherwise the first option
 * of each list.
 */
export function pickInitialVariant(
  inventory,
  { colors = [], sizes = [], attributes = [] } = {}
) {
  const fallback = {
    color: colors[0] ?? null,
    size: sizes[0] ?? null,
    attribute: attributes[0] ?? null,
  };
  const pick = (options, value) => {
    const key = normalizeVariantValue(value);
    if (!key) return options.length ? undefined : null;
    return options.find((option) => normalizeVariantValue(option) === key);
  };

  for (const row of Array.isArray(inventory) ? inventory : []) {
    if (!(Number(row?.stock) > 0)) continue;
    const color = pick(colors, row.color);
    const size = pick(sizes, row.size);
    const attribute = pick(attributes, row.attributeValue);
    if (color === undefined || size === undefined || attribute === undefined) {
      continue;
    }
    return { color, size, attribute };
  }
  return fallback;
}

export function resolveProductStockLimit(product, options = {}) {
  const inventory = Array.isArray(product?.inventory) ? product.inventory : [];
  if (inventory.length > 0) {
    const match = findInventoryRow(inventory, options);
    if (!match) return 0;
    return normalizeStockLimit(match.stock);
  }

  const directStock = normalizeStockLimit(
    options.stockLimit ?? product?.stock ?? product?.qtyOnHand
  );
  if (directStock !== null) return directStock;
  if (product?.inStock === false) return 0;
  return null;
}

export function resolveSetStockLimit(setDoc, options = {}) {
  return normalizeStockLimit(options.stockLimit ?? setDoc?.stock);
}

// Varyantları ayırt eden benzersiz satır anahtarı
export function makeLineId(
  id,
  { color = null, size = null, attribute = null, items = null } = {}
) {
  // ürün hattı
  if (!items || !Array.isArray(items) || items.length === 0) {
    const c = normalizeVariantValue(color) ?? "";
    const s = normalizeVariantValue(size) ?? "";
    const a = normalizeVariantValue(attribute) ?? "";
    return `${id}|${c}|${s}|${a}`;
  }
  // set hattı — deterministik sıralama ile anahtar
  const sorted = [...items].sort((a, b) => {
    const key = (x) =>
      [
        String(x.productId || ""),
        String(x.color || ""),
        String(x.size || ""),
        String(x.attribute || ""),
        String(x.qtyInSet || 1),
      ].join("\u0001");
    return key(a).localeCompare(key(b));
  });

  const key = sorted
    .map((it) =>
      [
        it.productId || "",
        it.color || "",
        it.size || "",
        it.attribute || "",
        it.qtyInSet || 1,
      ].join("~")
    )
    .join("|");
  return `${id}||SET||${key}`;
}

/**
 * Variant key of a stored line. Product lines are re-keyed from their fields so
 * lines saved before keys were case-insensitive still match.
 */
export function lineKeyOf(item) {
  if (!item) return "";
  if (item.kind === "set" || !item.id) return item.lineId;
  return makeLineId(item.id, item);
}

export function sumScopedQty(items, candidate) {
  if (candidate.kind === "set") {
    const setId = String(candidate.setId || candidate.id || "");
    return items.reduce((sum, item) => {
      const sameSet =
        item?.kind === "set" && String(item?.setId || item?.id || "") === setId;
      return sameSet ? sum + (Number(item?.qty) || 0) : sum;
    }, 0);
  }

  return items.reduce((sum, item) => {
    return lineKeyOf(item) === candidate.lineId
      ? sum + (Number(item?.qty) || 0)
      : sum;
  }, 0);
}

/**
 * Works out how much of an add-to-cart request fits in stock.
 * Returns null when the product has no id; qtyToAdd is 0 when nothing fits.
 */
export function planCartAdd(items, product, options = {}) {
  const kind = (options.kind || product?.kind || "product").toLowerCase();
  const rawId =
    product?.id ||
    product?._id ||
    product?.slug ||
    options.productId ||
    options.setId ||
    null;
  const baseId = rawId ? String(rawId) : null;
  if (!baseId) return null;

  const lineId = makeLineId(baseId, options);
  const stockLimit =
    kind === "set"
      ? resolveSetStockLimit(product, options)
      : resolveProductStockLimit(product, options);
  const requestedQty = normalizeQty(options.qty || 1);
  const scopedQty = sumScopedQty(items, {
    kind,
    id: baseId,
    setId: options.setId || baseId,
    lineId,
  });
  const allowedAdditional =
    stockLimit === null ? requestedQty : Math.max(0, stockLimit - scopedQty);

  return {
    kind,
    baseId,
    lineId,
    stockLimit,
    requestedQty,
    qtyToAdd: Math.min(requestedQty, allowedAdditional),
  };
}

// Earlier builds keyed cart lines case-sensitively, so a saved cart can hold
// "iPhone 13 Pro" and "iphone 13 pro" as two lines of the same stock. Merge
// lines that share one key: the first line wins, quantities add up and are
// capped at its known stock limit.
export function mergeDuplicateLines(items = []) {
  const merged = [];
  const byKey = new Map();
  for (const item of Array.isArray(items) ? items : []) {
    const key = lineKeyOf(item);
    const existing = key ? byKey.get(key) : null;
    if (!existing) {
      const copy = { ...item };
      merged.push(copy);
      if (key) byKey.set(key, copy);
      continue;
    }
    const total = (Number(existing.qty) || 0) + (Number(item.qty) || 0);
    const limit = Number.isFinite(Number(existing.maxQty)) && existing.maxQty !== null
      ? Math.max(1, Number(existing.maxQty))
      : null;
    existing.qty = limit === null ? total : Math.min(total, limit);
  }
  return merged;
}
