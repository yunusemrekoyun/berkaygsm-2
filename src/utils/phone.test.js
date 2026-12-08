import { describe, expect, it } from "vitest";

import {
  isOptionalTrPhoneValid,
  normalizeTrMobile,
  normalizeTrPhoneLocal,
  toTrMobileWithCountryCode,
} from "./phone.js";
import { formatTrPhoneForSubmit } from "./phoneMask.js";

describe("normalizeTrMobile", () => {
  it.each([
    ["+905321234567", "5321234567"],
    ["+90 532 123 45 67", "5321234567"],
    ["+90 (532) 123-45-67", "5321234567"],
    ["905321234567", "5321234567"],
    ["00905321234567", "5321234567"],
    ["05321234567", "5321234567"],
    ["0532 123 45 67", "5321234567"],
    ["5321234567", "5321234567"],
    ["532 123 4567", "5321234567"],
    ["+90 0532 123 45 67", "5321234567"],
    ["  +90 532 123 45 67  ", "5321234567"],
    [5321234567, "5321234567"],
  ])("%s -> %s", (input, expected) => {
    expect(normalizeTrMobile(input)).toBe(expected);
  });

  it.each([
    [null],
    [undefined],
    [""],
    ["   "],
    ["abc"],
    ["532123456"], // 9 hane
    ["53212345678"], // 11 hane, 0 ile başlamıyor
    ["+9053212345"], // kesilmiş eski MNG çıktısı
    ["9053212345"], // kesilmiş eski MNG çıktısı
    ["02121234567"], // sabit hat
    ["+90 212 123 45 67"], // sabit hat
    ["+1 202 555 0143"], // yabancı numara
  ])("%s -> null", (input) => {
    expect(normalizeTrMobile(input)).toBeNull();
  });

  it("round-trips checkout submit format", () => {
    const submitted = formatTrPhoneForSubmit("0532 123 45 67");
    expect(submitted).toBe("+905321234567");
    expect(normalizeTrMobile(submitted)).toBe("5321234567");
  });
});

describe("normalizeTrPhoneLocal", () => {
  it("accepts landlines", () => {
    expect(normalizeTrPhoneLocal("+90 212 123 45 67")).toBe("2121234567");
    expect(normalizeTrPhoneLocal("0212 123 45 67")).toBe("2121234567");
  });

  it("rejects malformed numbers", () => {
    expect(normalizeTrPhoneLocal("0123")).toBeNull();
    expect(normalizeTrPhoneLocal("0000000000")).toBeNull();
  });
});

describe("toTrMobileWithCountryCode", () => {
  it("adds the 90 prefix for SMS APIs", () => {
    expect(toTrMobileWithCountryCode("+90 532 123 45 67")).toBe("905321234567");
    expect(toTrMobileWithCountryCode("05321234567")).toBe("905321234567");
    expect(toTrMobileWithCountryCode("5321234567")).toBe("905321234567");
  });

  it("returns null for invalid input", () => {
    expect(toTrMobileWithCountryCode("12345")).toBeNull();
    expect(toTrMobileWithCountryCode("")).toBeNull();
  });
});

describe("isOptionalTrPhoneValid", () => {
  it("accepts blank values and full numbers", () => {
    expect(isOptionalTrPhoneValid(undefined)).toBe(true);
    expect(isOptionalTrPhoneValid(null)).toBe(true);
    expect(isOptionalTrPhoneValid("  ")).toBe(true);
    expect(isOptionalTrPhoneValid("+905321234567")).toBe(true);
    expect(isOptionalTrPhoneValid("0212 123 45 67")).toBe(true);
  });

  it("rejects incomplete numbers", () => {
    expect(isOptionalTrPhoneValid("+90532")).toBe(false);
    expect(isOptionalTrPhoneValid("+909")).toBe(false);
    expect(isOptionalTrPhoneValid(formatTrPhoneForSubmit("+90 9"))).toBe(false);
  });
});
