import { describe, expect, it } from "vitest";
import { foldSearchText, matchesSearchText } from "./searchText.js";

describe("foldSearchText", () => {
  it("folds Turkish capitals without combining marks", () => {
    expect(foldSearchText("Araç İçi")).toBe("araç içi");
    expect(foldSearchText("HIZLI ŞARJ")).toBe("hizli şarj");
  });

  it("handles empty input", () => {
    expect(foldSearchText(null)).toBe("");
    expect(foldSearchText("   ")).toBe("");
  });
});

describe("matchesSearchText", () => {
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
