// Every server-side renderer that prints an order's colours (legal documents,
// CSV export, label printer, print agent snapshot, receipt template, admin
// notifications) shows a colour name, never the stored code.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { registerColorNames } from "../utils/colors.js";
import {
  LEGAL_DOCUMENT_KEYS,
  buildLegalDocument,
  legalContextFromOrder,
  legalDocumentToText,
} from "./legal/documents.js";
import { orderToCsvRow } from "./services/orderCsvExport.js";
import { buildOrderLabelTspl } from "./utils/printLabelTspl.js";
import { snapshotWithColorNames } from "./services/printJobService.js";
import { shapeNotification } from "./controllers/adminNotificationController.js";
import { formatVariantSummary } from "../shared/orderPrintTemplate.js";

const CODES = /#?(4D1821|E8F2FF|FFFFFF)/i;

const order = {
  orderNumber: "CL-3001",
  createdAt: new Date("2026-12-01T10:00:00Z"),
  customer: { fullName: "Ali Veli", email: "ali@example.com" },
  address: { fullName: "Ali Veli", phone: "5551112233", city: "Kütahya", addressLine: "Cd. 1" },
  items: [
    { name: "Kılıf", qty: 1, unitPrice: 100, variant: { color: "#4D1821", size: "M" } },
    { name: "Kablo", qty: 2, unitPrice: 50, variant: { color: "#E8F2FF" } },
    {
      kind: "set",
      name: "Set",
      qty: 1,
      unitPrice: 200,
      variant: { color: "#FFFFFF" },
      selections: [{ productId: "p1", productName: "Kılıf", color: "#4D1821", qtyInSet: 1 }],
    },
  ],
  subtotal: 400,
  total: 400,
  accounting: {
    stockUsage: [{ productId: "p1", productName: "Kılıf", color: "#E8F2FF", qty: 1 }],
  },
};

beforeAll(() => {
  registerColorNames([{ value: "#4D1821", labels: { tr: "Bordo" } }]);
});
afterAll(() => {
  registerColorNames([]);
});

describe("server renderers print colour names", () => {
  it("legal documents", () => {
    for (const key of Object.values(LEGAL_DOCUMENT_KEYS)) {
      const text = legalDocumentToText(buildLegalDocument(key, legalContextFromOrder(order)));
      expect(text).toContain("Bordo / M");
      expect(text).toContain("Kablo (Beyaz)");
      expect(text).not.toMatch(CODES);
    }
  });

  it("CSV export", () => {
    const row = orderToCsvRow(order).join(";");
    expect(row).toContain("Kılıf (Bordo / M) x1");
    expect(row).not.toMatch(CODES);
  });

  it("label printer and the print agent snapshot", async () => {
    const snapshot = await snapshotWithColorNames(order);
    expect(snapshot.items[0].variant.color).toBe("Bordo");
    expect(snapshot.items[1].variant.color).toBe("Beyaz");
    expect(snapshot.items[2].selections[0].color).toBe("Bordo");
    expect(snapshot.accounting.stockUsage[0].color).toBe("Beyaz");
    expect(JSON.stringify(snapshot)).not.toMatch(CODES);
    // The stored order is left alone.
    expect(order.items[0].variant.color).toBe("#4D1821");

    const tspl = buildOrderLabelTspl(order);
    expect(tspl).toContain("Renk Bordo");
    expect(tspl).not.toMatch(CODES);
  });

  it("receipt template variant summary", () => {
    expect(formatVariantSummary({ color: "#4D1821", size: "M" })).toBe("Renk: Bordo / Model: M");
    expect(formatVariantSummary({ color: "#E8F2FF" })).toBe("Renk: Beyaz");
  });

  it("low-stock notifications stored with a code", () => {
    const shaped = shapeNotification({
      _id: "n1",
      type: "low_stock",
      message: "Kılıf (#4D1821 / M) stoğu 2 adede düştü.",
      data: { color: "#4D1821", size: "M", variantLabel: "#4D1821 / M" },
    });
    expect(shaped.data.variantLabel).toBe("Bordo / M");
    expect(shaped.message).toBe("Kılıf (Bordo / M) stoğu 2 adede düştü.");
  });
});
