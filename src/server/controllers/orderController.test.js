import { describe, expect, it } from "vitest";

import {
  createOrder,
  matchesPublicTrackingEmail,
  shapeCustomerOrder,
  shapePublicOrder,
  validateCombinedTrackedStock,
} from "./orderController.js";

describe("validateCombinedTrackedStock", () => {
  it("accepts stock that is already reserved for the active payment session", async () => {
    const productId = "6617f5b8f31ad8a471111111";
    const variantKey = "||||";
    const productMap = new Map([
      [
        productId,
        {
          _id: productId,
          inventory: [
            {
              color: null,
              size: null,
              attributeValue: null,
              qtyOnHand: 0,
              stockCatalog: 0,
            },
          ],
        },
      ],
    ]);
    const productStockMap = new Map([
      [
        productId,
        {
          itemMap: new Map([[variantKey, { qtyOnHand: 0 }]]),
        },
      ],
    ]);
    const catalogNeedMap = new Map([
      [productId, new Map([[variantKey, { qty: 1 }]])],
    ]);

    await expect(
      validateCombinedTrackedStock({
        productMap,
        productStockMap,
        catalogNeedMap,
        setNeedMap: new Map(),
        reservedStockEntries: [
          {
            productId,
            color: null,
            size: null,
            attribute: null,
            qty: 1,
          },
        ],
      })
    ).resolves.toBeUndefined();
  });

  it("still rejects mixed direct and set demand when reservation plus live stock is insufficient", async () => {
    const productId = "6617f5b8f31ad8a471111112";
    const variantKey = "||||";
    const productMap = new Map([
      [
        productId,
        {
          _id: productId,
          inventory: [
            {
              color: null,
              size: null,
              attributeValue: null,
              qtyOnHand: 0,
              stockCatalog: 0,
            },
          ],
        },
      ],
    ]);
    const productStockMap = new Map([
      [
        productId,
        {
          itemMap: new Map([[variantKey, { qtyOnHand: 0 }]]),
        },
      ],
    ]);
    const catalogNeedMap = new Map([
      [productId, new Map([[variantKey, { qty: 1 }]])],
    ]);
    const setNeedMap = new Map([[productId, new Map([[variantKey, 1]])]]);

    await expect(
      validateCombinedTrackedStock({
        productMap,
        productStockMap,
        catalogNeedMap,
        setNeedMap,
        reservedStockEntries: [
          {
            productId,
            color: null,
            size: null,
            attribute: null,
            qty: 1,
          },
        ],
      })
    ).rejects.toMatchObject({
      message: "Ürün ve set toplamı için yeterli stok yok",
      code: "INSUFFICIENT_STOCK",
      extra: expect.objectContaining({
        needed: 2,
        available: 1,
        availableNow: 0,
        reserved: 1,
        directQty: 1,
        setQty: 1,
      }),
    });
  });
});

describe("matchesPublicTrackingEmail", () => {
  it("matches normalized guest and payer emails", () => {
    expect(
      matchesPublicTrackingEmail(
        {
          customer: { email: "Guest@Example.com " },
          payment: { payer: { email: "payer@example.com" } },
        },
        " guest@example.com "
      )
    ).toBe(true);

    expect(
      matchesPublicTrackingEmail(
        {
          customer: { email: "" },
          payment: { payer: { email: "payer@example.com" } },
        },
        "PAYER@example.com"
      )
    ).toBe(true);
  });

  it("matches populated user email and rejects mismatches", () => {
    expect(
      matchesPublicTrackingEmail(
        {
          user: { email: "member@example.com" },
        },
        "member@example.com"
      )
    ).toBe(true);

    expect(
      matchesPublicTrackingEmail(
        {
          customer: { email: "guest@example.com" },
          payment: { payer: { email: "payer@example.com" } },
          user: { email: "member@example.com" },
        },
        "other@example.com"
      )
    ).toBe(false);

    expect(matchesPublicTrackingEmail({}, "")).toBe(false);
  });
});

describe("invoice visibility in customer and public order shapes", () => {
  const doc = {
    _id: "6617f5b8f31ad8a471111112",
    orderNumber: "CL-TEST-1",
    items: [],
    customer: { name: "Ayşe", email: "ayse@example.com", phone: "05321234567" },
    invoicePdf: {
      storagePath: "private/invoices/a.pdf",
      filename: "a.pdf",
      originalName: "a.pdf",
      bytes: 10,
    },
  };

  it("tells the logged-in owner that an invoice exists", () => {
    expect(shapeCustomerOrder(doc).invoicePdf).toEqual({ uploaded: true });
  });

  it("hides invoice information from public order tracking", () => {
    const shaped = shapePublicOrder(doc);
    expect(shaped.invoicePdf).toBeUndefined();
  });
});

describe("accepted contract version in the customer order shape", () => {
  it("returns the accepted version and date, never the IP", () => {
    const acceptedAt = new Date("2026-12-01T10:00:00Z");
    const shaped = shapeCustomerOrder({
      _id: "6617f5b8f31ad8a471111113",
      items: [],
      legalConsent: { accepted: true, version: "2026-12-v1", acceptedAt, ip: "1.2.3.4" },
    });
    expect(shaped.legalConsent).toEqual({ version: "2026-12-v1", acceptedAt });
  });

  it("is null for orders placed before the checkout consent", () => {
    expect(shapeCustomerOrder({ _id: "6617f5b8f31ad8a471111114", items: [] }).legalConsent).toBeNull();
  });
});

describe("createOrder (retired direct order route)", () => {
  it("answers 410 so the call is not reported as a server error", async () => {
    const res = {
      statusCode: 0,
      body: null,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(body) {
        this.body = body;
        return this;
      },
    };
    await createOrder({ body: {} }, res);
    expect(res.statusCode).toBe(410);
    expect(res.body.code).toBe("DIRECT_ORDER_CREATION_DISABLED");
  });
});
