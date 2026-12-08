import { describe, expect, it } from "vitest";
import {
  contactMessageSchema,
  orderStatusUpdateSchema,
  paynetInitializeSchema,
  printJobFailSchema,
  stockSyncSchema,
  stockUpdateSchema,
  stockUpsertSchema,
} from "./schemas.js";
import { validateBody } from "../middleware/validate.js";

const OWNER = "64b7f0c2a1b2c3d4e5f60718";

describe("order / payment schemas", () => {
  const base = {
    addressSnapshot: { fullName: "Ali Veli", city: "Kütahya" },
    items: [{ id: "p1", qty: "2", variant: { color: " Siyah ", size: "" } }],
  };

  it("parses product items without kind, coerces qty and normalises optional text", () => {
    const parsed = paynetInitializeSchema.parse({ ...base, couponCode: "  ", note: " not " });
    expect(parsed.items[0].qty).toBe(2);
    expect(parsed.items[0].variant).toEqual({ color: "Siyah", size: null, attribute: null });
    expect(parsed.couponCode).toBeNull();
    expect(parsed.note).toBe("not");
  });

  it("parses set items and leaves a missing qtyInSet to the service default", () => {
    const parsed = paynetInitializeSchema.parse({
      addressId: "a1",
      items: [{ id: "s1", kind: "set", selections: [{ productId: "p1" }] }],
    });
    expect(parsed.items[0].selections[0].qtyInSet).toBeUndefined();
  });

  it("folds quantity and variant aliases into the canonical item keys", () => {
    const parsed = paynetInitializeSchema.parse({
      addressId: "a1",
      items: [
        { id: "p1", quantity: 5 },
        { productId: "p2", count: "3", color: " Red ", attributeValue: "256GB" },
        { id: "p3", amount: 2, variant: { colour: "Blue", attributeValue: "128GB", size: "M" } },
        { id: "p4", q: 4, variant: { selectedColor: "Green" } },
        {
          kind: "SET",
          setId: "s1",
          qty: 2,
          items: [
            { id: "x1", qty: 3, colour: "Black", attributeValue: "64GB" },
            { product: { _id: "x2" }, quantity: "2" },
            { productId: { _id: "x3" }, qtyInSet: 1 },
          ],
        },
      ],
    });
    expect(parsed.items).toEqual([
      { kind: "product", id: "p1", qty: 5, variant: { color: null, size: null, attribute: null } },
      { kind: "product", id: "p2", qty: 3, variant: { color: "Red", size: null, attribute: "256GB" } },
      { kind: "product", id: "p3", qty: 2, variant: { color: "Blue", size: "M", attribute: "128GB" } },
      { kind: "product", id: "p4", qty: 4, variant: { color: "Green", size: null, attribute: null } },
      {
        kind: "set",
        id: "s1",
        qty: 2,
        selections: [
          { productId: "x1", color: "Black", size: null, attribute: "64GB", qtyInSet: 3 },
          { productId: "x2", color: null, size: null, attribute: null, qtyInSet: 2 },
          { productId: "x3", color: null, size: null, attribute: null, qtyInSet: 1 },
        ],
      },
    ]);
  });

  it("treats empty quantities as missing and rejects garbage ones", () => {
    const parsed = paynetInitializeSchema.parse({
      addressId: "a1",
      items: [
        { id: "p1", qty: null },
        { id: "p2", qty: "" },
        { id: "s1", kind: "set", selections: [{ productId: "x", qtyInSet: "" }] },
      ],
    });
    expect(parsed.items[0].qty).toBeUndefined();
    expect(parsed.items[1].qty).toBeUndefined();
    expect(parsed.items[2].selections[0].qtyInSet).toBeUndefined();
    expect(
      paynetInitializeSchema.safeParse({ addressId: "a1", items: [{ id: "p1", qty: "abc" }] }).success
    ).toBe(false);
  });

  it("accepts addressId null as no saved address", () => {
    const parsed = paynetInitializeSchema.parse({ ...base, addressId: null });
    expect(parsed.addressId).toBeNull();
  });

  it("rejects an empty cart and a missing address with Turkish messages", () => {
    expect(paynetInitializeSchema.safeParse({ addressId: "a1", items: [] }).error.issues[0].message).toBe(
      "Sepet boş"
    );
    expect(
      paynetInitializeSchema.safeParse({ items: base.items }).error.issues[0].message
    ).toBe("addressId veya addressSnapshot zorunlu");
  });

  it("keeps the identity number optional and leaves its checks to the controller", () => {
    expect(paynetInitializeSchema.parse(base).identityNumber).toBeNull();
    expect(paynetInitializeSchema.parse({ ...base, identityNumber: "" }).identityNumber).toBeNull();
    expect(paynetInitializeSchema.parse({ ...base, identityNumber: "100 000 001 46" }).identityNumber).toBe(
      "100 000 001 46"
    );
    expect(paynetInitializeSchema.parse({ ...base, identityNumber: "123" }).identityNumber).toBe("123");
  });

  it("keeps the expected total so the controller can compare it", () => {
    expect(paynetInitializeSchema.parse({ ...base, expectedTotal: 123.45 }).expectedTotal).toBe(123.45);
    expect(paynetInitializeSchema.parse({ ...base, expectedTotal: "99.90" }).expectedTotal).toBe("99.90");
    expect(paynetInitializeSchema.parse({ ...base, expectedTotal: null }).expectedTotal).toBeNull();
    expect(paynetInitializeSchema.parse(base).expectedTotal).toBeUndefined();
  });
});

describe("stock schemas", () => {
  it("applies mode and component defaults", () => {
    const upsert = stockUpsertSchema.parse({ ownerModel: "Product", owner: OWNER, qtyOnHand: 1 });
    expect(upsert.mode).toBe("set");
    const sync = stockSyncSchema.parse({
      ownerModel: "Set",
      owner: OWNER,
      rows: [{ qtyOnHand: "3", isActive: "false" }],
    });
    expect(sync.rows[0]).toMatchObject({ qtyOnHand: 3, isActive: false, components: [] });
  });

  it("keeps originalQtyOnHand on sync rows so the delta path runs", () => {
    const sync = stockSyncSchema.parse({
      ownerModel: "Product",
      owner: OWNER,
      rows: [{ color: "Siyah", qtyOnHand: 10, originalQtyOnHand: "8" }, { color: "Mavi", qtyOnHand: 2 }],
    });
    expect(sync.rows[0].originalQtyOnHand).toBe(8);
    expect(sync.rows[1].originalQtyOnHand).toBeUndefined();
  });

  it("validateBody passes originalQtyOnHand through to the handler", () => {
    const req = {
      body: { ownerModel: "Product", owner: OWNER, rows: [{ qtyOnHand: 10, originalQtyOnHand: 8 }] },
    };
    let called = false;
    validateBody(stockSyncSchema)(req, {}, () => {
      called = true;
    });
    expect(called).toBe(true);
    expect(req.body.rows[0]).toMatchObject({ qtyOnHand: 10, originalQtyOnHand: 8 });
  });

  it("keeps missing sku and note undefined on update, and clears them on empty", () => {
    expect(stockUpdateSchema.parse({ delta: "-2" })).toEqual({ delta: -2 });
    expect(stockUpdateSchema.parse({ sku: "", note: null })).toEqual({ sku: null, note: null });
    expect(stockUpdateSchema.safeParse({}).success).toBe(false);
  });

  it("requires the quantity the upsert mode uses and does not turn empty into 0", () => {
    const row = { ownerModel: "Product", owner: OWNER };
    expect(stockUpsertSchema.safeParse({ ...row, qtyOnHand: "" }).success).toBe(false);
    expect(stockUpsertSchema.safeParse({ ...row, qtyOnHand: null }).success).toBe(false);
    expect(stockUpsertSchema.safeParse({ ...row, mode: "inc", delta: "" }).success).toBe(false);
    expect(stockUpsertSchema.parse({ ...row, mode: "inc", delta: "-3" }).delta).toBe(-3);
    expect(stockUpsertSchema.parse({ ...row, qtyOnHand: 0 }).note).toBeUndefined();
  });

  it("treats an empty originalQtyOnHand as absent and accepts stock/quantity aliases", () => {
    const sync = stockSyncSchema.parse({
      ownerModel: "Product",
      owner: OWNER,
      rows: [
        { color: "A", qtyOnHand: 10, originalQtyOnHand: null },
        { color: "B", qtyOnHand: 10, originalQtyOnHand: "" },
        { color: "C", stock: "4" },
        { color: "D", quantity: 6, originalQtyOnHand: 0 },
      ],
    });
    expect(sync.rows.map((r) => [r.qtyOnHand, r.originalQtyOnHand])).toEqual([
      [10, undefined],
      [10, undefined],
      [4, undefined],
      [6, 0],
    ]);
    expect(
      stockSyncSchema.safeParse({ ownerModel: "Product", owner: OWNER, rows: [{ qtyOnHand: "" }] }).success
    ).toBe(false);
  });
});

describe("misc schemas", () => {
  it("contact message: Turkish messages and honeypot default", () => {
    const ok = contactMessageSchema.parse({
      name: "Ayşe",
      email: "a@b.co",
      subject: "Soru",
      message: "Merhaba, bir sorum var.",
    });
    expect(ok.hp).toBe("");
    expect(ok.phone).toBeNull();
    expect(
      contactMessageSchema.safeParse({ ...ok, email: "x" }).error.issues[0].message
    ).toBe("Geçerli bir e-posta adresi girin");
    expect(contactMessageSchema.parse({ ...ok, turnstileToken: " tok " }).turnstileToken).toBe("tok");
  });

  it("contact message: rejects an incomplete phone number", () => {
    const base = {
      name: "Ayşe",
      email: "a@b.co",
      subject: "Soru",
      message: "Merhaba, bir sorum var.",
    };
    expect(
      contactMessageSchema.safeParse({ ...base, phone: "+90532" }).error.issues[0].message
    ).toBe("Telefon numarası geçersiz");
    expect(contactMessageSchema.parse({ ...base, phone: "+905321234567" }).phone).toBe(
      "+905321234567"
    );
    expect(contactMessageSchema.parse({ ...base, phone: "" }).phone).toBeNull();
  });

  it("order status update: null means unchanged", () => {
    expect(
      orderStatusUpdateSchema.parse({
        status: " Shipped ",
        fromStatus: null,
        paymentMethod: null,
        paymentTxnId: null,
        markPaid: null,
        shipmentMode: "manual",
      })
    ).toEqual({ status: "shipped", shipmentMode: "manual" });
    expect(orderStatusUpdateSchema.parse({ paymentMethod: "cash", markPaid: true })).toEqual({
      paymentMethod: "cash",
      markPaid: true,
    });
  });

  it("print job failure: boolish retryable", () => {
    expect(printJobFailSchema.parse({ retryable: "yes" }).retryable).toBe(true);
    expect(printJobFailSchema.parse({}).retryable).toBeUndefined();
  });
});
