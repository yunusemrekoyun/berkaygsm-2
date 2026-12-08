import { describe, expect, it } from "vitest";
import {
  contactMessageSchema,
  orderCreateSchema,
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
    const parsed = orderCreateSchema.parse({ ...base, couponCode: "  ", note: " not " });
    expect(parsed.items[0].qty).toBe(2);
    expect(parsed.items[0].variant).toEqual({ color: "Siyah", size: null, attribute: null });
    expect(parsed.couponCode).toBeNull();
    expect(parsed.note).toBe("not");
  });

  it("parses set items and applies defaults", () => {
    const parsed = orderCreateSchema.parse({
      addressId: "a1",
      items: [{ id: "s1", kind: "set", selections: [{ productId: "p1" }] }],
    });
    expect(parsed.items[0].selections[0].qtyInSet).toBe(1);
  });

  it("rejects an empty cart and a missing address with Turkish messages", () => {
    expect(orderCreateSchema.safeParse({ addressId: "a1", items: [] }).error.issues[0].message).toBe(
      "Sepet boş"
    );
    expect(
      orderCreateSchema.safeParse({ items: base.items }).error.issues[0].message
    ).toBe("addressId veya addressSnapshot zorunlu");
  });

  it("keeps the identity number optional on payment start", () => {
    expect(paynetInitializeSchema.parse(base).identityNumber).toBeNull();
    expect(paynetInitializeSchema.parse({ ...base, identityNumber: "" }).identityNumber).toBeNull();
    expect(
      paynetInitializeSchema.safeParse({ ...base, identityNumber: "123" }).error.issues[0].message
    ).toBe("TC kimlik numarası 11 haneli olmalı");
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
    const upsert = stockUpsertSchema.parse({ ownerModel: "Product", owner: OWNER });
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

  it("coerces update numbers and fills missing optional text with null", () => {
    expect(stockUpdateSchema.parse({ delta: "-2" })).toEqual({ delta: -2, sku: null, note: null });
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

  it("print job failure: boolish retryable", () => {
    expect(printJobFailSchema.parse({ retryable: "yes" }).retryable).toBe(true);
    expect(printJobFailSchema.parse({}).retryable).toBeUndefined();
  });
});
