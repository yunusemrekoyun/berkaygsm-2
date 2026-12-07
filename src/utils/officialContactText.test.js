import { describe, expect, it } from "vitest";
import { cleanLegacyHoursTitle, replaceLegacyContactText } from "./officialContactText.js";
import { OFFICIAL_SUPPORT_EMAIL } from "../config/siteContact.js";

describe("replaceLegacyContactText", () => {
  it("rewrites old contact addresses", () => {
    expect(replaceLegacyContactText("destek@berkaygsm.com")).toBe(OFFICIAL_SUPPORT_EMAIL);
    expect(replaceLegacyContactText(null)).toBe("");
  });

  it("keeps the legal seller name untouched", () => {
    expect(replaceLegacyContactText("Yücel Aydın – Berkay GSM")).toBe("Yücel Aydın – Berkay GSM");
  });
});

describe("cleanLegacyHoursTitle", () => {
  it("rewrites the old brand and drops the timezone label", () => {
    expect(cleanLegacyHoursTitle("Çalışma saatleri (CET)")).toBe("Çalışma saatleri");
    expect(cleanLegacyHoursTitle("Berkay GSM çalışma saatleri")).toBe("CepLife çalışma saatleri");
    expect(cleanLegacyHoursTitle("hello@berkaygsm.com")).toBe(OFFICIAL_SUPPORT_EMAIL);
  });
});
