import { z } from "zod";
import { isOptionalTrPhoneValid } from "../../utils/phone.js";
import {
  COLOR_NAME_MAX_LENGTH,
  canonicalHexColor,
  looksLikeColorCode,
} from "../../utils/colors.js";

const objectId = z
  .string()
  .regex(/^[0-9a-fA-F]{24}$/, "owner geçerli bir ObjectId olmalı");

// Optional text: "", null and a missing key all become null. The .optional()
// before the transform keeps a missing key valid under zod 4, where a
// transformed schema is otherwise required.
const optionalTrimmed = (schema) =>
  z
    .union([schema, z.literal(""), z.null(), z.undefined()])
    .optional()
    .transform((val) => {
    if (val === undefined || val === null) return null;
    if (typeof val === "string") {
      const trimmed = val.trim();
      return trimmed.length ? trimmed : null;
    }
    return val;
  });

// Optional text for partial updates: a missing key stays undefined (field
// unchanged); "" and null become null (field cleared).
const optionalTrimmedPatch = (schema) =>
  z
    .union([schema, z.literal(""), z.null(), z.undefined()])
    .optional()
    .transform((val) => {
      if (val === undefined) return undefined;
      if (val === null) return null;
      if (typeof val === "string") {
        const trimmed = val.trim();
        return trimmed.length ? trimmed : null;
      }
      return val;
    });

// Optional TR phone: blank or a full number ("+90532" is rejected).
const optionalTrPhone = z
  .string()
  .trim()
  .max(32, "Telefon numarası geçersiz")
  .refine(isOptionalTrPhoneValid, "Telefon numarası geçersiz");

const isBlank = (value) =>
  value === undefined ||
  value === null ||
  (typeof value === "string" && value.trim() === "");

const blankToUndefined = (value) => (isBlank(value) ? undefined : value);

// First value that is not undefined, null or "".
const firstPresent = (...values) => values.find((value) => !isBlank(value));

// Numeric field where "", null and a missing key all mean "not sent".
const optionalNumber = (schema) => z.preprocess(blankToUndefined, schema.optional());

const plainObject = (value) =>
  value && typeof value === "object" && !Array.isArray(value) ? value : null;

const boolish = z
  .union([z.boolean(), z.string()])
  .transform((value) => {
    if (typeof value === "boolean") return value;
    if (typeof value === "string") {
      const normalized = value.trim().toLowerCase();
      if (["true", "1", "yes", "on"].includes(normalized)) return true;
      if (["false", "0", "no", "off"].includes(normalized)) return false;
    }
    return undefined;
  })
  .optional();

const stockRowBase = {
  color: optionalTrimmed(z.string().min(1)),
  size: optionalTrimmed(z.string().min(1)),
  attributeValue: optionalTrimmed(z.string().min(1)),
  components: z
    .array(
      z.object({
        product: objectId,
        quantity: z.coerce.number().int().min(1).default(1),
        color: optionalTrimmed(z.string().min(1)),
        size: optionalTrimmed(z.string().min(1)),
        attributeValue: optionalTrimmed(z.string().min(1)),
      })
    )
    .optional(),
  qtyOnHand: z.coerce.number().int().min(0).optional(),
  sku: optionalTrimmed(z.string().max(64)),
  isActive: boolish,
  note: optionalTrimmed(z.string().max(500)),
};

export const stockUpsertSchema = z.object({
  ownerModel: z.enum(["Product", "Set"]),
  owner: objectId,
  color: stockRowBase.color,
  size: stockRowBase.size,
  attributeValue: stockRowBase.attributeValue,
  components: stockRowBase.components,
  qtyOnHand: optionalNumber(z.coerce.number().int().min(0)),
  delta: optionalNumber(z.coerce.number().int()),
  sku: stockRowBase.sku,
  isActive: stockRowBase.isActive,
  // A missing note leaves an existing row's note unchanged.
  note: optionalTrimmedPatch(z.string().max(500)),
  mode: z.enum(["set", "inc"]).default("set"),
}).superRefine((data, ctx) => {
  if (data.mode === "set" && data.qtyOnHand === undefined) {
    ctx.addIssue({ code: "custom", path: ["qtyOnHand"], message: "qtyOnHand zorunlu" });
  }
  if (data.mode === "inc" && data.delta === undefined) {
    ctx.addIssue({ code: "custom", path: ["delta"], message: "delta zorunlu" });
  }
});

const stockSyncRowSchema = z.preprocess(
  (raw) => {
    const row = plainObject(raw);
    if (!row) return raw;
    // stock / quantity are accepted as aliases of qtyOnHand.
    return { ...row, qtyOnHand: firstPresent(row.qtyOnHand, row.stock, row.quantity) };
  },
  z.object({
    color: stockRowBase.color,
    size: stockRowBase.size,
    attributeValue: stockRowBase.attributeValue,
    components: stockRowBase.components.default([]),
    qtyOnHand: z.coerce.number().int().min(0),
    // Quantity the admin form loaded; lets the sync apply only the delta.
    // "" and null mean "no original" (a full set), not 0.
    originalQtyOnHand: optionalNumber(z.coerce.number().int().min(0)),
    sku: stockRowBase.sku,
    isActive: stockRowBase.isActive,
    note: stockRowBase.note,
  })
);

export const stockSyncSchema = z.object({
  ownerModel: z.enum(["Product", "Set"]),
  owner: objectId,
  rows: z.array(stockSyncRowSchema),
});

export const stockUpdateSchema = z
  .object({
    qtyOnHand: optionalNumber(z.coerce.number().int().min(0)),
    delta: optionalNumber(z.coerce.number().int()),
    // A missing key leaves the field unchanged; "" / null clears it.
    sku: optionalTrimmedPatch(z.string().max(64)),
    isActive: boolish,
    note: optionalTrimmedPatch(z.string().max(500)),
  })
  .refine(
    (data) =>
      data.qtyOnHand !== undefined ||
      data.delta !== undefined ||
      data.sku !== undefined ||
      data.isActive !== undefined ||
      data.note !== undefined,
    "Güncellemek için en az bir alan gönderin"
  );

// Cart items: the aliases the checkout service has always accepted (quantity,
// colour, attributeValue, selections as "items", ...) are folded into the
// canonical keys here, because z.object would otherwise strip them.
function normalizeSetSelectionInput(raw) {
  const sel = plainObject(raw);
  if (!sel) return raw;
  const productRef = plainObject(sel.product);
  const productIdRef = plainObject(sel.productId);
  const productId = firstPresent(
    productIdRef ? productIdRef._id : sel.productId,
    sel.id,
    sel._id,
    sel.ref,
    productRef?._id
  );
  return {
    productId: productId === undefined ? undefined : String(productId),
    color: firstPresent(sel.color, sel.colour),
    size: sel.size,
    attribute: firstPresent(sel.attribute, sel.attributeValue),
    qtyInSet: firstPresent(sel.qtyInSet, sel.qty, sel.quantity),
  };
}

function normalizeOrderItemInput(raw) {
  const item = plainObject(raw);
  if (!item) return raw;
  const kind =
    String(item.kind || (item.setId ? "set" : "product")).toLowerCase() === "set"
      ? "set"
      : "product";
  const id = firstPresent(
    item.id,
    item.ref,
    item._id,
    kind === "product" ? item.productId : item.setId
  );
  const base = {
    kind,
    id: id === undefined ? undefined : String(id).trim(),
    qty: firstPresent(item.qty, item.quantity, item.count, item.amount, item.q),
  };
  if (kind === "set") {
    return {
      ...base,
      selections: Array.isArray(item.selections)
        ? item.selections
        : Array.isArray(item.items)
          ? item.items
          : item.selections,
    };
  }
  const variant = plainObject(item.variant) || {};
  return {
    ...base,
    variant: {
      color: firstPresent(
        variant.color,
        variant.colour,
        item.color,
        item.colour,
        variant.selectedColor
      ),
      size: firstPresent(variant.size, item.size),
      attribute: firstPresent(
        variant.attribute,
        variant.attributeValue,
        item.attribute,
        item.attributeValue
      ),
    },
  };
}

const orderQty = optionalNumber(z.coerce.number().int().min(1).max(999));

const orderSetSelection = z.preprocess(
  normalizeSetSelectionInput,
  z.object({
    productId: z.string().min(1, "Seçim için productId zorunlu"),
    color: optionalTrimmed(z.string().min(1)),
    size: optionalTrimmed(z.string().min(1)),
    attribute: optionalTrimmed(z.string().min(1)),
    // Missing means 1; the service applies that default.
    qtyInSet: orderQty,
  })
);

const orderItemBase = z.object({
  id: z.string().min(1, "Öğe id zorunlu"),
  qty: orderQty,
});

const orderProductItemSchema = orderItemBase.extend({
  kind: z.literal("product").optional(),
  variant: z
    .object({
      color: optionalTrimmed(z.string().min(1)),
      size: optionalTrimmed(z.string().min(1)),
      attribute: optionalTrimmed(z.string().min(1)),
    })
    .optional(),
});

const orderSetItemSchema = orderItemBase.extend({
  kind: z.literal("set"),
  selections: z.array(orderSetSelection).min(1, "Set seçimleri zorunlu"),
});

export const orderItemsSchema = z
  .array(
    z.preprocess(
      normalizeOrderItemInput,
      z.discriminatedUnion("kind", [orderProductItemSchema, orderSetItemSchema])
    )
  )
  .min(1, "Sepet boş");

const orderCreateBaseSchema = z.object({
  // null means "no saved address", the same as a missing key.
  addressId: z.string().nullish(),
  addressSnapshot: z
    .object({
      fullName: z.string().optional(),
      phone: z.string().optional(),
      country: z.string().optional(),
      city: z.string().optional(),
      district: z.string().optional(),
      postalCode: z.string().optional(),
      addressLine: z.string().optional(),
    })
    .optional(),
  items: orderItemsSchema,
  couponCode: optionalTrimmed(z.string().max(120)),
  note: optionalTrimmed(z.string().max(1000)),
});

export const paynetInitializeSchema = orderCreateBaseSchema
  .extend({
    // Checked in the controller so the customer gets one clear message.
    legalConsent: z.any().optional(),
    // The total shown at checkout; the controller rejects the payment when
    // the server total differs. Not coerced: "" or null must mean "no check".
    expectedTotal: z.union([z.number(), z.string()]).optional().nullable(),
    // Format and checksum are checked by normaliseInvoiceIdentity in the
    // controller, which also tolerates inner spaces.
    identityNumber: optionalTrimmed(z.string().max(32)),
    guestCustomer: z
      .object({
        fullName: optionalTrimmed(z.string().min(2).max(120)),
        email: optionalTrimmed(z.string().trim().email().max(160)),
        phone: optionalTrimmed(
          optionalTrPhone
        ),
      })
      .optional(),
  })
  .refine(
    (data) => data.addressId || data.addressSnapshot,
    "addressId veya addressSnapshot zorunlu"
  );

// PATCH /orders/admin/:id/status. null means "unchanged" for every field.
export const orderStatusUpdateSchema = z.object({
  status: z.preprocess(blankToUndefined, z.string().trim().toLowerCase().max(40).optional()),
  fromStatus: z.preprocess(blankToUndefined, z.string().trim().max(40).optional()),
  paymentMethod: z.preprocess(
    (value) => (value === null ? undefined : value),
    z.string().trim().max(40).optional()
  ),
  paymentTxnId: z.preprocess(
    (value) => (value === null ? undefined : value),
    z.string().trim().max(200).optional()
  ),
  markPaid: z.preprocess(
    (value) => (value === null ? undefined : value),
    z.union([z.boolean(), z.string().trim().max(10), z.number()]).optional()
  ),
  shipmentMode: z.preprocess(blankToUndefined, z.string().trim().max(40).optional()),
});

export const printJobClaimSchema = z.object({
  agentId: optionalTrimmed(z.string().max(120)).optional(),
  printerName: optionalTrimmed(z.string().max(160)).optional(),
});

export const printJobCompleteSchema = z.object({
  printerName: optionalTrimmed(z.string().max(160)).optional(),
});

export const printJobFailSchema = z.object({
  printerName: optionalTrimmed(z.string().max(160)).optional(),
  error: optionalTrimmed(z.string().max(1000)),
  retryable: boolish,
});

export const customerReceiptConfigSchema = z.object({
  slogan: optionalTrimmed(z.string().max(120)),
  message: optionalTrimmed(z.string().max(600)),
  instagramUrl: optionalTrimmed(z.string().max(160)),
  tiktokUrl: optionalTrimmed(z.string().max(160)),
});

export const contactMessageSchema = z.object({
  name: z.string().trim().min(2, "Ad Soyad zorunlu").max(120),
  email: z.string().trim().email("Geçerli bir e-posta adresi girin").max(160),
  phone: optionalTrimmed(
    optionalTrPhone
  ),
  subject: z.string().trim().min(3, "Konu zorunlu").max(160),
  message: z.string().trim().min(10, "Mesaj çok kısa").max(4000),
  hp: z.string().trim().max(200).optional().default(""),
  turnstileToken: z.string().trim().max(4096).optional().nullable(),
});

const COLOR_HEX_REGEX = /^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

// A colour name is shown to customers in place of the code, so it must read
// as a word: no "#", rgb() or bare hex digits.
const colorNameText = z
  .string()
  .trim()
  .max(
    COLOR_NAME_MAX_LENGTH,
    `Renk adı en fazla ${COLOR_NAME_MAX_LENGTH} karakter olabilir`
  )
  .refine((value) => !looksLikeColorCode(value), "Renk adı bir renk kodu olamaz");

export const colorNameUpsertSchema = z.object({
  value: z
    .string()
    .trim()
    .regex(COLOR_HEX_REGEX, "Geçerli bir renk kodu girin")
    .transform((value) => canonicalHexColor(value)),
  labels: z.object({
    tr: colorNameText.pipe(z.string().min(1, "Türkçe renk adı zorunlu")),
    en: z.preprocess(
      (value) => (value === undefined || value === null ? "" : value),
      colorNameText
    ),
  }),
});
