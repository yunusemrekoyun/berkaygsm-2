import { afterEach, describe, expect, it, vi } from "vitest";
import {
  COLOR_PALETTE,
  colorCodeToHex,
  findNearestPaletteColor,
  formatColorLabel,
  formatVariantParts,
  formatVariantText,
  getColorInfo,
  getColorNamesVersion,
  getRegisteredColorNames,
  looksLikeColorCode,
  notifyColorNames,
  registerColorNames,
  resolveColorName,
  subscribeColorNames,
} from "./colors.js";

// Anything that would show a colour as a code.
const CODE_LIKE = /#|rgb|hsl|^[0-9a-f]{3,8}$/i;

afterEach(() => {
  registerColorNames([], { silent: true });
});

describe("colour labels never show a code", () => {
  const inputs = [
    "#FFFFFF",
    "#ffffff",
    "FFFFFF",
    "#fff",
    "fff",
    "#4D1821",
    "#E8F2FF",
    "#3C3C3C",
    "#F7F7F7",
    "#4D182180",
    "#ABCD",
    "rgb(77, 24, 33)",
    "rgba(77 24 33 / 50%)",
    "hsl(350, 52%, 20%)",
    "#12",
    "#GGGGGG",
    "#",
    "0x4d1821",
    "4d18",
    "oklch(0.5 0.1 20)",
    "color(display-p3 1 0 0)",
  ];

  for (const input of inputs) {
    it(`${JSON.stringify(input)} -> a name`, () => {
      const label = formatColorLabel(input);
      expect(label).toBeTruthy();
      expect(label).not.toMatch(CODE_LIKE);
      expect(getColorInfo(input).label).toBe(label);
    });
  }

  it("also for every palette colour and every language", () => {
    for (const entry of COLOR_PALETTE) {
      for (const lang of ["tr", "en", "de", undefined]) {
        expect(formatColorLabel(entry.value, lang)).not.toMatch(CODE_LIKE);
      }
    }
  });

  it("empty values give an empty label", () => {
    for (const input of [null, undefined, "", "   "]) {
      expect(formatColorLabel(input)).toBe("");
      expect(resolveColorName(input).source).toBe("empty");
    }
  });
});

describe("resolveColorName", () => {
  it("palette codes and palette names give the palette name", () => {
    expect(resolveColorName("#000000")).toMatchObject({ label: "Siyah", source: "palette" });
    expect(resolveColorName("#fff")).toMatchObject({ label: "Beyaz", source: "palette", hex: "#FFFFFF" });
    expect(resolveColorName("White")).toMatchObject({ label: "Beyaz", source: "palette" });
    expect(resolveColorName("siyah")).toMatchObject({ label: "Siyah", source: "palette" });
  });

  it("a named custom colour gives its name", () => {
    registerColorNames([{ value: "#4d1821", labels: { tr: "Bordo", en: "Burgundy" } }]);
    expect(resolveColorName("#4D1821")).toMatchObject({
      label: "Bordo",
      source: "custom",
      hex: "#4D1821",
    });
    expect(formatColorLabel("4d1821")).toBe("Bordo");
    expect(formatColorLabel("rgb(77, 24, 33)")).toBe("Bordo");
  });

  it("an unnamed custom colour gives the nearest palette name", () => {
    expect(resolveColorName("#F7F7F7")).toMatchObject({ label: "Beyaz", source: "nearest" });
    expect(resolveColorName("#E8F2FF")).toMatchObject({ label: "Beyaz", source: "nearest" });
    expect(resolveColorName("#3C3C3C")).toMatchObject({ label: "Kömür Grisi", source: "nearest" });
    expect(resolveColorName("#0A0A0A").label).toBe("Siyah");
    expect(resolveColorName("#1D3355").label).toBe("Lacivert");
    // The live catalogue's burgundy.
    expect(resolveColorName("#4D1821")).toMatchObject({ label: "Bordo", source: "nearest" });
  });

  it("a named custom colour still reports the suggested nearest name", () => {
    registerColorNames([{ value: "#F7F7F7", labels: { tr: "Kırık Beyaz" } }]);
    expect(resolveColorName("#F7F7F7")).toMatchObject({
      label: "Kırık Beyaz",
      suggestedLabel: "Beyaz",
    });
  });

  it("a plain word stored as the colour is shown as it is", () => {
    expect(resolveColorName("Gece Mavisi")).toMatchObject({ label: "Gece Mavisi", source: "text" });
    expect(resolveColorName("  Gece Mavisi ")).toMatchObject({ label: "Gece Mavisi" });
    // Words made of a-f letters are words, not codes.
    for (const word of ["Cafe", "Bed", "Fade", "Dada", "Decade"]) {
      expect(resolveColorName(word)).toMatchObject({ label: word, source: "text" });
      expect(getColorInfo(word)).toMatchObject({ swatch: "", isHex: false });
    }
  });

  it("an unusable code falls back to a generic word", () => {
    expect(resolveColorName("#12")).toMatchObject({ label: "Özel renk", source: "fallback" });
    expect(resolveColorName("#GGGGGG").label).toBe("Özel renk");
  });

  it("keeps the swatch code for drawing the dot", () => {
    expect(getColorInfo("#4d1821")).toMatchObject({ swatch: "#4D1821", isHex: true, value: "#4D1821" });
    expect(getColorInfo("Gece Mavisi")).toMatchObject({ swatch: "", isHex: false });
    expect(getColorInfo("Bordo")).toMatchObject({ swatch: "#6D1A2B", label: "Bordo" });
  });
});

describe("findNearestPaletteColor", () => {
  it("returns the palette entry itself for an exact match", () => {
    expect(findNearestPaletteColor("#B80F0A")?.name).toBe("Crimson");
  });

  it("picks the closest entry by RGB distance", () => {
    expect(findNearestPaletteColor("#B0150F")?.name).toBe("Crimson");
    expect(findNearestPaletteColor("#4060E0")?.name).toBe("Royal Blue");
    expect(findNearestPaletteColor("#FFFFFE")?.name).toBe("White");
  });

  it("returns null for anything that is not a code", () => {
    expect(findNearestPaletteColor("Bordo")).toBeNull();
    expect(findNearestPaletteColor(null)).toBeNull();
  });
});

describe("colour codes", () => {
  it("colorCodeToHex understands hex, alpha hex, rgb() and hsl()", () => {
    expect(colorCodeToHex("#abc")).toBe("#AABBCC");
    expect(colorCodeToHex("4d1821")).toBe("#4D1821");
    expect(colorCodeToHex("#4D182180")).toBe("#4D1821");
    expect(colorCodeToHex("rgb(77,24,33)")).toBe("#4D1821");
    expect(colorCodeToHex("hsl(0, 0%, 100%)")).toBe("#FFFFFF");
    expect(colorCodeToHex("Bordo")).toBeNull();
    expect(colorCodeToHex("fff")).toBe("#FFFFFF");
    expect(colorCodeToHex("FFFFFF")).toBe("#FFFFFF");
    expect(colorCodeToHex("Cafe")).toBeNull();
    expect(colorCodeToHex("Bed")).toBeNull();
  });

  it("looksLikeColorCode tells codes from names", () => {
    for (const code of ["#fff", "#4D1821", "4d1821", "rgb(1,2,3)", "#12", "0x4d1821"]) {
      expect(looksLikeColorCode(code)).toBe(true);
    }
    for (const name of ["Bordo", "Gece Mavisi", "Kırık Beyaz", "Cafe", "Fade", "", null]) {
      expect(looksLikeColorCode(name)).toBe(false);
    }
  });
});

describe("registry", () => {
  it("normalises codes, trims names and skips unusable entries", () => {
    registerColorNames([
      { value: "4d1821", labels: { tr: "  Bordo ", en: "Burgundy" } },
      { value: "#abc", labels: { en: "Light Blue" } },
      { value: "not-a-code", labels: { tr: "X" } },
      { value: "#123456", labels: { tr: "" } },
      { value: "#654321", labels: { tr: "#654321" } },
      null,
    ]);
    expect(getRegisteredColorNames()).toEqual([
      { value: "#4D1821", labels: { tr: "Bordo", en: "Burgundy" } },
      { value: "#AABBCC", labels: { tr: "", en: "Light Blue" } },
    ]);
    // A Turkish name is missing: the English one is used.
    expect(formatColorLabel("#AABBCC")).toBe("Light Blue");
  });

  it("replaces the whole list and notifies subscribers once per change", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeColorNames(listener);
    const before = getColorNamesVersion();

    expect(registerColorNames([{ value: "#4D1821", labels: { tr: "Bordo" } }])).toBe(true);
    expect(registerColorNames([{ value: "#4D1821", labels: { tr: "Bordo" } }])).toBe(false);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(getColorNamesVersion()).toBe(before + 1);

    registerColorNames([{ value: "#3C3C3C", labels: { tr: "Füme" } }], { silent: true });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(formatColorLabel("#4D1821")).toBe("Bordo");
    expect(formatColorLabel("#3C3C3C")).toBe("Füme");

    // A silent registration is announced later with notifyColorNames().
    notifyColorNames();
    expect(listener).toHaveBeenCalledTimes(2);

    unsubscribe();
    registerColorNames([]);
    notifyColorNames();
    expect(listener).toHaveBeenCalledTimes(2);
  });
});

describe("variant text", () => {
  it("shows the colour name next to size and attribute", () => {
    registerColorNames([{ value: "#4D1821", labels: { tr: "Bordo" } }]);
    expect(formatVariantParts({ color: "#4D1821", size: "M", attribute: "128GB" })).toEqual([
      "Bordo",
      "M",
      "128GB",
    ]);
    expect(formatVariantText({ color: "#FFFFFF", attributeValue: "iPhone 15" })).toBe(
      "Beyaz / iPhone 15"
    );
    expect(formatVariantText({ color: "#F7F7F7", size: "L" }, " • ")).toBe("Beyaz • L");
    expect(formatVariantText({ size: "M" })).toBe("M");
    expect(formatVariantText(null)).toBe("");
  });
});
