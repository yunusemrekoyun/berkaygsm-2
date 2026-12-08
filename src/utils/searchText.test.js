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


describe("foldSearchText (admin cases)", () => {
  it("folds Turkish capitals without combining marks", () => {
    expect(foldSearchText("Araç İçi")).toBe("araç içi");
    expect(foldSearchText("HIZLI ŞARJ")).toBe("hizli şarj");
  });

  it("handles empty input", () => {
    expect(foldSearchText(null)).toBe("");
    expect(foldSearchText("   ")).toBe("");
  });
});

describe("matchesSearchText (admin cases)", () => {
  it("matches lower-case Turkish queries against capitalised labels", () => {
    expect(matchesSearchText("Araç İçi Tutucu", "araç içi")).toBe(true);
    expect(matchesSearchText("Ultra İnce Kılıf", "ultra ince")).toBe(true);
    expect(matchesSearchText("HIZLI ŞARJ Adaptör", "hızlı şarj")).toBe(true);
    expect(matchesSearchText("Hızlı Şarj Kablo", "HIZLI")).toBe(true);
  });

  it("returns true for an empty query and false for no match", () => {
    expect(matchesSearchText("Kılıf", "")).toBe(true);
    expect(matchesSearchText("Kılıf", "şarj")).toBe(false);
  });
});
