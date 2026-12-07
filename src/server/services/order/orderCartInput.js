/**
 * Checkout input handling: sanitising cart items, resolving the delivery
 * address, matching product variants and validating set selections.
 */
import mongoose from "mongoose";
import UserDetails from "../../models/UserDetails.js";
import Product from "../../models/Product.js";
import { hydrateProductsWithInventory } from "../../utils/stockItemHelpers.js";
import {
  fail,
  makeVariantKey,
  sanitizeVariantValue,
  variantKeyOf,
} from "./orderCommon.js";

export async function resolveAddressSnapshot({
  userId,
  addressId,
  fallbackSnapshot = null,
}) {
  if (addressId && mongoose.Types.ObjectId.isValid(addressId)) {
    const details = await UserDetails.findOne({ user: userId });
    const addr = details?.addresses?.id(addressId);
    if (addr) {
      return {
        fullName: addr.fullName,
        phone: addr.phone,
        country: addr.country,
        city: addr.city,
        district: addr.district,
        postalCode: addr.postalCode,
        addressLine: addr.addressLine,
      };
    }
  }
  if (fallbackSnapshot) {
    return {
      fullName: fallbackSnapshot.fullName || "",
      phone: fallbackSnapshot.phone || "",
      country: fallbackSnapshot.country || "",
      city: fallbackSnapshot.city || "",
      district: fallbackSnapshot.district || "",
      postalCode: fallbackSnapshot.postalCode || "",
      addressLine: fallbackSnapshot.addressLine || "",
    };
  }
  fail(404, "Adres bulunamadı");
}

export function sanitizeCheckoutItemsInput(rawItems = []) {
  if (!Array.isArray(rawItems)) return [];
  const list = [];
  for (const raw of rawItems) {
    if (!raw) continue;
    const inferredKind =
      raw.kind ||
      (raw.setId ? "set" : raw.productId || raw.ref ? "product" : "product");
    const kind = String(inferredKind).toLowerCase() === "set" ? "set" : "product";
    const idCandidate =
      raw.id ||
      raw.ref ||
      raw._id ||
      (kind === "product" ? raw.productId : raw.setId);
    const id = idCandidate ? String(idCandidate).trim() : "";
    if (!id) continue;
    const qtyRaw =
      raw.qty ??
      raw.quantity ??
      raw.count ??
      raw.amount ??
      raw.q ??
      1;
    const qty = Math.max(1, Number(qtyRaw) || 1);

    if (kind === "set") {
      const selectionsSource = Array.isArray(raw.selections)
        ? raw.selections
        : Array.isArray(raw.items)
        ? raw.items
        : [];
      const selections = selectionsSource
        .map((sel) => {
          const productId =
            sel?.productId ||
            sel?.id ||
            sel?._id ||
            sel?.ref ||
            sel?.product?._id ||
            sel?.productId?._id;
          if (!productId) return null;
          return {
            productId: String(productId),
            color: sanitizeVariantValue(sel?.color ?? sel?.colour ?? null),
            size: sanitizeVariantValue(sel?.size ?? null),
            attribute: sanitizeVariantValue(
              sel?.attribute ?? sel?.attributeValue ?? null
            ),
            qtyInSet: Math.max(
              1,
              Number(sel?.qtyInSet ?? sel?.qty ?? sel?.quantity ?? 1) || 1
            ),
          };
        })
        .filter(Boolean);

      list.push({
        kind,
        id,
        qty,
        selections,
      });
      continue;
    }

    const variant = raw.variant && typeof raw.variant === "object" ? raw.variant : {};
    const sanitizedVariant = {
      color: sanitizeVariantValue(
        variant.color ??
          variant.colour ??
          raw.color ??
          raw.colour ??
          variant.selectedColor ??
          null
      ),
      size: sanitizeVariantValue(variant.size ?? raw.size ?? null),
      attribute: sanitizeVariantValue(
        variant.attribute ??
          variant.attributeValue ??
          raw.attribute ??
          raw.attributeValue ??
          null
      ),
    };

    list.push({
      kind,
      id,
      qty,
      variant: sanitizedVariant,
      color: sanitizedVariant.color,
      size: sanitizedVariant.size,
      attribute: sanitizedVariant.attribute,
    });
  }
  return list;
}

export function summarizeOrderItems(orderItems = []) {
  return orderItems.map((item) => ({
    kind: item.kind,
    ref: item.ref?.toString?.() || String(item.ref),
    name: item.name,
    unitPrice: item.unitPrice,
    qty: item.qty,
  }));
}

function normalizeVariantInput(raw) {
  const variant =
    raw?.variant && typeof raw.variant === "object" ? raw.variant : {};
  return {
    color: sanitizeVariantValue(
      variant.color ??
        variant.colour ??
        raw.color ??
        raw.colour ??
        variant.selectedColor ??
        null
    ),
    size: sanitizeVariantValue(variant.size ?? raw.size ?? null),
    attribute: sanitizeVariantValue(
      variant.attribute ??
        variant.attributeValue ??
        raw.attribute ??
        raw.attributeValue ??
        null
    ),
  };
}

export function resolveCatalogVariant(product, rawItem) {
  const inventory = Array.isArray(product?.inventory)
    ? product.inventory
    : [];
  const normalized = normalizeVariantInput(rawItem);
  const hasSelection =
    normalized.color !== null ||
    normalized.size !== null ||
    normalized.attribute !== null;

  if (!inventory.length) {
    return {
      status: "ok",
      variant: normalized,
      index: -1,
      key: hasSelection ? makeVariantKey(normalized) : null,
    };
  }

  const candidateKey = makeVariantKey(normalized);

  if (hasSelection) {
    const idx = inventory.findIndex((row) => variantKeyOf(row) === candidateKey);
    if (idx < 0) {
      return {
        status: "invalid",
        variant: normalized,
        index: -1,
        key: candidateKey,
      };
    }
    const row = inventory[idx];
    return {
      status: "ok",
      variant: {
        color: row?.color ?? normalized.color ?? null,
        size: row?.size ?? normalized.size ?? null,
        attribute: row?.attributeValue ?? normalized.attribute ?? null,
      },
      index: idx,
      key: candidateKey,
    };
  }

  if (inventory.length === 1) {
    const row = inventory[0];
    const variant = {
      color: row?.color ?? null,
      size: row?.size ?? null,
      attribute: row?.attributeValue ?? null,
    };
    return {
      status: "ok",
      variant,
      index: 0,
      key: makeVariantKey(variant),
    };
  }

  const uniqueKeys = Array.from(
    new Set(inventory.map((row) => variantKeyOf(row)))
  ).filter(Boolean);

  if (uniqueKeys.length === 1) {
    const key = uniqueKeys[0];
    const idx = inventory.findIndex((row) => variantKeyOf(row) === key);
    const row = inventory[idx];
    const variant = {
      color: row?.color ?? null,
      size: row?.size ?? null,
      attribute: row?.attributeValue ?? null,
    };
    return { status: "ok", variant, index: idx, key };
  }

  return {
    status: "missing",
    variant: normalized,
    index: -1,
    key: candidateKey,
  };
}

function resolveExpectedSetSelections(setDoc) {
  return (Array.isArray(setDoc?.products) ? setDoc.products : []).map(
    (entry, index) => ({
      index,
      productId:
        entry?.product?._id?.toString?.() ||
        entry?.product?.id?.toString?.() ||
        entry?.product?.toString?.() ||
        null,
      qtyInSet: Math.max(1, Number(entry?.quantity || 1) || 1),
      productName: entry?.product?.name || "",
    })
  );
}

export function validateSetSelections(setDoc, rawSelections = []) {
  const expectedSelections = resolveExpectedSetSelections(setDoc);
  if (!expectedSelections.length) {
    fail(400, "Set içeriği boş olduğu için siparişe eklenemez", {
      setId: String(setDoc?._id || ""),
    });
  }

  if (rawSelections.length !== expectedSelections.length) {
    fail(400, "Set içeriği seçimleri eksik veya geçersiz", {
      setId: String(setDoc?._id || ""),
      expectedCount: expectedSelections.length,
      receivedCount: rawSelections.length,
    });
  }

  const remainingSelections = rawSelections.map((selection, index) => ({
    selection,
    index,
    used: false,
  }));

  return expectedSelections.map((expected, index) => {
    const match = remainingSelections.find((entry) => {
      if (entry.used) return false;
      const receivedProductId = String(entry.selection?.productId || "").trim();
      const receivedQtyInSet = Math.max(
        1,
        Number(entry.selection?.qtyInSet || 1) || 1
      );
      return (
        receivedProductId &&
        receivedProductId === expected.productId &&
        receivedQtyInSet === expected.qtyInSet
      );
    });

    if (!match) {
      const productMatch = remainingSelections.find((entry) => {
        if (entry.used) return false;
        return String(entry.selection?.productId || "").trim() === expected.productId;
      });

      if (productMatch) {
        const receivedQtyInSet = Math.max(
          1,
          Number(productMatch.selection?.qtyInSet || 1) || 1
        );
        fail(400, "Set ürün adedi set tanımıyla eşleşmiyor", {
          setId: String(setDoc?._id || ""),
          index,
          productId: expected.productId,
          expectedQtyInSet: expected.qtyInSet,
          receivedQtyInSet,
        });
      }

      fail(400, "Set seçimi set tanımıyla eşleşmiyor", {
        setId: String(setDoc?._id || ""),
        index,
        expectedProductId: expected.productId,
        receivedProductId: null,
      });
    }

    match.used = true;
    const selection = match.selection;
    const receivedProductId = String(selection?.productId || "").trim();

    return {
      productId: expected.productId,
      productName: expected.productName,
      qtyInSet: expected.qtyInSet,
      color: selection?.color ?? null,
      size: selection?.size ?? null,
      attribute: selection?.attribute ?? null,
    };
  });
}

export async function ensureProductLoaded(map, id) {
  const key = String(id || "").trim();
  if (!key) return null;
  if (map.has(key)) return map.get(key);

  let product = null;
  if (mongoose.Types.ObjectId.isValid(key)) {
    product = await Product.findById(key).populate("category");
  }
  if (!product) {
    product = await Product.findOne({ slug: key }).populate("category");
  }
  if (product) {
    await hydrateProductsWithInventory([product]);
    const normalizedKey = String(product._id);
    map.set(normalizedKey, product);
    if (normalizedKey !== key) {
      map.set(key, product);
    }
  }
  return product;
}
