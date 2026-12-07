import { describe, expect, it } from "vitest";
import {
  DEFAULT_INVOICE_IDENTITY,
  isValidTckn,
  isValidVkn,
  normaliseInvoiceIdentity,
} from "./tckn.js";

describe("isValidTckn", () => {
  it("accepts numbers that pass the official checksum", () => {
    expect(isValidTckn("10000000146")).toBe(true);
    expect(isValidTckn("12345678950")).toBe(true);
  });

  it("rejects wrong checksums, leading zero and wrong length", () => {
    expect(isValidTckn("12345678901")).toBe(false);
    expect(isValidTckn("02345678950")).toBe(false);
    expect(isValidTckn("1234567895")).toBe(false);
    expect(isValidTckn("123456789500")).toBe(false);
    expect(isValidTckn("1234567895a")).toBe(false);
    expect(isValidTckn("")).toBe(false);
    expect(isValidTckn(null)).toBe(false);
  });

  it("does not treat the e-arşiv placeholder as a real TCKN", () => {
    expect(isValidTckn(DEFAULT_INVOICE_IDENTITY)).toBe(false);
  });
});

describe("isValidVkn", () => {
  it("accepts a valid tax number", () => {
    expect(isValidVkn("1150389183")).toBe(true);
  });

  it("rejects an invalid tax number", () => {
    expect(isValidVkn("1150389184")).toBe(false);
    expect(isValidVkn("115038918")).toBe(false);
  });
});

describe("normaliseInvoiceIdentity", () => {
  it("uses 11111111111 when left empty", () => {
    expect(normaliseInvoiceIdentity("")).toMatchObject({
      valid: true,
      identityNumber: "11111111111",
      type: "default",
    });
    expect(normaliseInvoiceIdentity("   ").identityNumber).toBe("11111111111");
    expect(normaliseInvoiceIdentity(null).identityNumber).toBe("11111111111");
  });

  it("keeps the placeholder when typed explicitly", () => {
    expect(normaliseInvoiceIdentity("11111111111")).toMatchObject({
      valid: true,
      type: "default",
    });
  });

  it("accepts a valid TCKN as an individual", () => {
    expect(normaliseInvoiceIdentity(" 10000000146 ")).toMatchObject({
      valid: true,
      identityNumber: "10000000146",
      type: "individual",
    });
  });

  it("rejects a VKN unless company invoices are enabled", () => {
    const result = normaliseInvoiceIdentity("1150389183");
    expect(result.valid).toBe(false);
    expect(result.identityNumber).toBeNull();
    expect(result.message).toMatch(/11 haneli/);
  });

  it("accepts a valid VKN as a company when enabled", () => {
    expect(
      normaliseInvoiceIdentity("1150389183", { allowCompany: true }),
    ).toMatchObject({
      valid: true,
      identityNumber: "1150389183",
      type: "company",
    });
  });

  it("rejects invalid input with a Turkish message", () => {
    const wrongTckn = normaliseInvoiceIdentity("12345678901");
    expect(wrongTckn.valid).toBe(false);
    expect(wrongTckn.identityNumber).toBeNull();
    expect(wrongTckn.message).toMatch(/T\.C\. kimlik/);

    expect(
      normaliseInvoiceIdentity("1150389184", { allowCompany: true }).message,
    ).toMatch(/vergi/);
    expect(normaliseInvoiceIdentity("12345").valid).toBe(false);
    expect(normaliseInvoiceIdentity("12a45678950").valid).toBe(false);
  });
});
