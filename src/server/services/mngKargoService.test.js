import { describe, expect, it } from "vitest";

import {
  normalizeShipmentRecord,
  parseCreateOrderResponse,
  resolveRecipientPhone,
} from "./mngKargoService.js";

describe("mngKargoService", () => {
  it("parses createOrder array responses and extracts shipmentId", () => {
    const parsed = parseCreateOrderResponse(
      [
        {
          orderInvoiceId: "1750706903",
          orderInvoiceDetailId: "883755048",
          shipperBranchCode: "04300100",
          referenceId: "AYY-20260415-81CO",
        },
      ],
      "AYY-20260415-81CO"
    );

    expect(parsed).toMatchObject({
      shipmentId: "1750706903",
      referenceId: "AYY-20260415-81CO",
      orderInvoiceId: "1750706903",
      orderInvoiceDetailId: "883755048",
      shipperBranchCode: "04300100",
    });
  });

  it("parses createOrder object responses as a fallback", () => {
    const parsed = parseCreateOrderResponse(
      {
        orderInvoiceDetailId: "883755048",
      },
      "AYY-20260415-81CO"
    );

    expect(parsed).toMatchObject({
      shipmentId: "883755048",
      referenceId: "AYY-20260415-81CO",
      orderInvoiceId: null,
      orderInvoiceDetailId: "883755048",
    });
  });

  it("normalizes nested shipment sync payloads without inventing a tracking url", () => {
    const normalized = normalizeShipmentRecord({
      shipment: {
        referenceId: "AYY-20260415-81CO",
        shipmentStatusCode: 3,
        shipmentNumber: "MNG123456",
      },
    });

    expect(normalized).toMatchObject({
      referenceId: "AYY-20260415-81CO",
      statusCode: 3,
      barcode: "MNG123456",
      trackingUrl: null,
      shipmentId: "MNG123456",
    });
  });

  it("normalizes root-level sync payloads", () => {
    const normalized = normalizeShipmentRecord({
      referenceId: "AYY-20260415-81CO",
      trackingUrl: "https://mng.example/track/123",
      shipmentId: "MNG123456",
      shipmentStatusCode: 5,
    });

    expect(normalized).toMatchObject({
      referenceId: "AYY-20260415-81CO",
      shipmentId: "MNG123456",
      barcode: null,
      trackingUrl: "https://mng.example/track/123",
      statusCode: 5,
    });
  });

  describe("resolveRecipientPhone", () => {
    it("strips the +90 prefix instead of truncating the number", () => {
      expect(resolveRecipientPhone({ address: { phone: "+905321234567" } })).toBe("5321234567");
      expect(resolveRecipientPhone({ address: { phone: "+90 532 123 45 67" } })).toBe("5321234567");
      expect(resolveRecipientPhone({ address: { phone: "905321234567" } })).toBe("5321234567");
      expect(resolveRecipientPhone({ address: { phone: "05321234567" } })).toBe("5321234567");
    });

    it("prefers a mobile number and falls back to the customer phone", () => {
      expect(
        resolveRecipientPhone({
          address: { phone: "0212 123 45 67" },
          customer: { phone: "+905551112233" },
        })
      ).toBe("5551112233");
      expect(resolveRecipientPhone({ address: { phone: "" }, customer: { phone: "+905551112233" } })).toBe(
        "5551112233"
      );
    });

    it("accepts a landline when no mobile exists and returns empty for garbage", () => {
      expect(resolveRecipientPhone({ address: { phone: "0212 123 45 67" } })).toBe("2121234567");
      expect(resolveRecipientPhone({ address: { phone: "12" } })).toBe("");
      expect(resolveRecipientPhone({})).toBe("");
    });
  });
});
