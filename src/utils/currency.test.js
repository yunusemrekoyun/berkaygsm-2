import { describe, expect, it } from "vitest";
import { formatTRY } from "./currency.js";

// Intl, para birimi ile tutar arasına bölünmez boşluk koyabilir.
const plain = (text) => text.replace(/\s/g, " ");

describe("formatTRY", () => {
  it("uses Turkish thousands and decimal separators", () => {
    expect(plain(formatTRY(2049.99))).toBe("₺2.049,99");
    expect(plain(formatTRY(4698.98))).toBe("₺4.698,98");
  });

  it("always shows two decimals", () => {
    expect(plain(formatTRY(0))).toBe("₺0,00");
    expect(plain(formatTRY(15))).toBe("₺15,00");
  });

  it("accepts numeric strings and falls back to zero for bad input", () => {
    expect(plain(formatTRY("1234.5"))).toBe("₺1.234,50");
    expect(plain(formatTRY(undefined))).toBe("₺0,00");
    expect(plain(formatTRY(null))).toBe("₺0,00");
    expect(plain(formatTRY("abc"))).toBe("₺0,00");
  });
});
