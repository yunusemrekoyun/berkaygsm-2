import { describe, expect, it } from "vitest";
import {
  CSV_BOM,
  ORDER_CSV_COLUMNS,
  buildOrdersCsv,
  escapeCsvCell,
  formatCsvPhone,
  orderAmounts,
} from "./orderCsvExport.js";

const order = {
  orderNumber: "AYY-20261201-ABC123",
  createdAt: new Date("2026-12-01T09:30:00Z"),
  customer: { fullName: "Şule Çağlar", email: "sule@example.com", phone: "+905321234567" },
  address: { city: "İstanbul" },
  items: [
    { name: "Kılıf", qty: 2, variant: { color: "Siyah" } },
    { name: "Şarj; Kablo", qty: 1 },
  ],
  subtotal: 450,
  shipping: 49.9,
  total: 449.9,
  pricing: { baseSubtotal: 500 },
  coupon: { discountAmount: 50 },
  status: "paid",
  payment: { status: "success", method: "online" },
};

describe("order CSV export", () => {
  it("starts with a BOM and uses ; with Turkish headers", () => {
    const csv = buildOrdersCsv([order]);
    expect(csv.startsWith(CSV_BOM)).toBe(true);
    const [header, row] = csv.slice(1).split("\r\n");
    expect(header).toBe(ORDER_CSV_COLUMNS.join(";"));
    expect(header).toContain("Sipariş No");
    const cells = row.split(";");
    expect(cells[0]).toBe("AYY-20261201-ABC123");
    expect(cells[2]).toBe("Şule Çağlar");
    expect(cells[4]).toBe("0532 123 45 67");
    expect(cells[5]).toBe("İstanbul");
    expect(row).toContain('"Kılıf (Siyah) x2, Şarj; Kablo x1"');
    expect(row).toContain("Ödendi");
    expect(row).toContain("Ödeme alındı - Online Ödeme");
  });

  it("keeps subtotal + shipping - discount = total with decimal commas", () => {
    expect(orderAmounts(order)).toEqual({ subtotal: 500, shipping: 49.9, discount: 100, total: 449.9 });
    const row = buildOrdersCsv([order]).split("\r\n")[1];
    expect(row).toContain(";500,00;49,90;100,00;449,90;");
  });

  it("falls back to the stored subtotal for old orders", () => {
    expect(orderAmounts({ subtotal: 100, shipping: 0, total: 90 })).toEqual({
      subtotal: 100,
      shipping: 0,
      discount: 10,
      total: 90,
    });
  });

  it("quotes special characters and neutralises formulas", () => {
    expect(escapeCsvCell('a "b"')).toBe('"a ""b"""');
    expect(escapeCsvCell("=HYPERLINK(1)")).toBe("'=HYPERLINK(1)");
    expect(escapeCsvCell("Ali,=X()")).toBe('"Ali,=X()"');
    expect(escapeCsvCell("a\tb")).toBe('"a\tb"');
    expect(escapeCsvCell("line\nbreak")).toBe('"line\nbreak"');
    expect(escapeCsvCell(null)).toBe("");
  });

  it("uses the registered user when the order has no customer snapshot", () => {
    const csv = buildOrdersCsv([
      {
        orderNumber: "AYY-1",
        user: { firstName: "Ali", lastName: "Veli", email: "ali@example.com", phone: "05320000000" },
        items: [],
        subtotal: 10,
        shipping: 0,
        total: 10,
      },
    ]);
    expect(csv).toContain("AYY-1;;Ali Veli;ali@example.com;0532 000 00 00;");
  });

  it("writes Turkish phones without a leading + and keeps others as they are", () => {
    expect(formatCsvPhone("+90 532 123 45 67")).toBe("0532 123 45 67");
    expect(formatCsvPhone("5321234567")).toBe("0532 123 45 67");
    expect(formatCsvPhone("+44 20 7946 0958")).toBe("+44 20 7946 0958");
    expect(formatCsvPhone("")).toBe("");
  });
});
