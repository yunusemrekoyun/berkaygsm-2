import { describe, expect, it } from "vitest";
import { validatePasswordPolicy } from "./passwordPolicy.js";

describe("validatePasswordPolicy", () => {
  it("accepts Turkish uppercase letters", () => {
    expect(validatePasswordPolicy("İstanbul.şifre").ok).toBe(true);
    expect(validatePasswordPolicy("ÇÖĞÜŞİ-1234").ok).toBe(true);
    expect(validatePasswordPolicy("çağrışımĞ!9").ok).toBe(true);
  });

  it("does not count Turkish letters as special characters", () => {
    const result = validatePasswordPolicy("Şifreğüçış1");
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/özel karakter/);
  });

  it("still requires an uppercase letter", () => {
    const result = validatePasswordPolicy("istanbul.şifre");
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/büyük harf/);
  });

  it("enforces the minimum length and accepts ASCII passwords", () => {
    expect(validatePasswordPolicy("Ab!1").ok).toBe(false);
    expect(validatePasswordPolicy("Password!1").ok).toBe(true);
  });
});
