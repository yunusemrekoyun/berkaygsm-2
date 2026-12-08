import { describe, expect, it } from "vitest";
import { foldSearchText, matchesSearchText } from "./searchText";

describe("foldSearchText", () => {
  it("folds dotted and dotless i to plain i", () => {
    expect(foldSearchText("İPHONE")).toBe("iphone");
    expect(foldSearchText("İphone")).toBe("iphone");
    expect(foldSearchText("IPHONE")).toBe("iphone");
    expect(foldSearchText("ıphone")).toBe("iphone");
  });

  it("keeps other Turkish letters", () => {
    expect(foldSearchText("ŞARJ ÇANTA ÖĞÜ")).toBe("şarj çanta öğü");
  });

  it("handles empty values", () => {
    expect(foldSearchText(null)).toBe("");
    expect(foldSearchText(undefined)).toBe("");
  });
});

describe("matchesSearchText", () => {
  it("matches iPhone names for any i/İ spelling", () => {
    expect(matchesSearchText("iPhone 16 Pro Kılıf", "İphone")).toBe(true);
    expect(matchesSearchText("iPhone 16 Pro Kılıf", "İPHONE")).toBe(true);
    expect(matchesSearchText("iPhone 16 Pro Kılıf", "iphone")).toBe(true);
    expect(matchesSearchText("iphone-16-pro-kilif", "KILIF")).toBe(true);
  });

  it("rejects text that does not contain the query", () => {
    expect(matchesSearchText("Samsung Kablo", "iphone")).toBe(false);
  });

  it("matches everything for an empty query", () => {
    expect(matchesSearchText("Samsung Kablo", "  ")).toBe(true);
  });
});
