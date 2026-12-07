import { describe, expect, it } from "vitest";
import { replaceLegacyContactText } from "./officialContactText.js";
import { OFFICIAL_SUPPORT_EMAIL } from "../config/siteContact.js";

describe("replaceLegacyContactText", () => {
  it("rewrites the old brand, timezone label and contact addresses", () => {
    expect(replaceLegacyContactText("Çalışma saatleri (CET)")).toBe("Çalışma saatleri");
    expect(replaceLegacyContactText("Berkay GSM destek")).toBe("CepLife destek");
    expect(replaceLegacyContactText("destek@berkaygsm.com")).toBe(OFFICIAL_SUPPORT_EMAIL);
    expect(replaceLegacyContactText(null)).toBe("");
  });
});
