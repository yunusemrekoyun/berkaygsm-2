import { describe, expect, it } from "vitest";
import {
  MAX_SEARCH_LENGTH,
  buildSearchCondition,
  buildSearchPattern,
} from "./searchPattern.js";

function matches(input, text) {
  return new RegExp(buildSearchPattern(input), "i").test(text);
}

describe("buildSearchPattern", () => {
  it("escapes regex syntax from user input", () => {
    expect(buildSearchPattern("a.b*(c)")).toBe("a\\.b\\*\\(c\\)");
    expect(matches("15 Pro (Max)", "iPhone 15 Pro (Max) Kılıf")).toBe(true);
    expect(matches(".*", "anything")).toBe(false);
    expect(() => new RegExp(buildSearchPattern("(a+)+$["), "i")).not.toThrow();
  });

  it("matches Turkish dotted and dotless i in both directions", () => {
    expect(matches("iphone", "İPHONE 15")).toBe(true);
    expect(matches("kılıf", "SİLİKON KILIF")).toBe(true);
    expect(matches("KILIF", "silikon kılıf")).toBe(true);
  });

  it("matches names stored in composed or decomposed Unicode", () => {
    const nfd = (text) => text.normalize("NFD");
    const name = "20W PD ÇIKIŞLI HIZLI ŞARJ ADAPTÖR";
    for (const stored of [name, nfd(name)]) {
      expect(matches("adaptör", stored)).toBe(true);
      expect(matches("ADAPTÖR", stored)).toBe(true);
      expect(matches("şarj", stored)).toBe(true);
      expect(matches("çıkışlı", stored)).toBe(true);
    }
    for (const stored of ["Type-C USB Şarj Kablosu", nfd("Type-C USB Şarj Kablosu")]) {
      expect(matches("Şarj Kablosu", stored)).toBe(true);
      expect(matches(nfd("şarj kablosu"), stored)).toBe(true);
    }
    expect(matches("iphone", nfd("İPHONE 16"))).toBe(true);
    expect(matches("adaptör", "ADAPTOR")).toBe(false);
  });

  it("trims, collapses whitespace and caps the length", () => {
    expect(buildSearchPattern("  sarj   kablo ")).toBe("sarj kablo");
    expect(buildSearchPattern("x".repeat(500))).toHaveLength(MAX_SEARCH_LENGTH);
    expect(buildSearchCondition("   ")).toBeNull();
    expect(buildSearchCondition("abc")).toEqual({ $regex: "abc", $options: "i" });
  });
});
