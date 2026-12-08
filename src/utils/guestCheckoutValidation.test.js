import { describe, expect, it } from "vitest";
import {
  shouldDropCouponForGuest,
  isValidEmail,
  normaliseGuestPhone,
  validateGuestCheckoutForm,
} from "./guestCheckoutValidation.js";

const validForm = {
  fullName: "Ayşe Yılmaz",
  email: "ayse@example.com",
  phone: "+90 532 123 45 67",
  country: "Türkiye",
  addressLine1: "Atatürk Cad. No: 5 D: 3",
  addressLine2: "",
  city: "Kütahya",
  state: "Merkez",
  postalCode: "",
};

describe("validateGuestCheckoutForm", () => {
  it("returns no errors for a complete form", () => {
    expect(validateGuestCheckoutForm(validForm)).toEqual({});
  });

  it("requires district (ilçe) and the address fields", () => {
    const errors = validateGuestCheckoutForm({
      ...validForm,
      state: " ",
      city: "",
      addressLine1: "",
      country: "",
    });
    expect(errors.state).toBe("İlçe zorunludur.");
    expect(errors.city).toBe("İl zorunludur.");
    expect(errors.addressLine1).toBeTruthy();
    expect(errors.country).toBeTruthy();
  });

  it("checks e-mail format", () => {
    expect(validateGuestCheckoutForm({ ...validForm, email: "ayse@" }).email).toBe(
      "Geçerli bir e-posta adresi girin."
    );
    expect(validateGuestCheckoutForm({ ...validForm, email: "" }).email).toBe(
      "E-posta adresi zorunludur."
    );
  });

  it("only accepts Turkish mobile numbers", () => {
    expect(validateGuestCheckoutForm({ ...validForm, phone: "0274 123 45 67" }).phone).toMatch(
      /cep telefonu/
    );
    expect(validateGuestCheckoutForm({ ...validForm, phone: "+90" }).phone).toBe(
      "Cep telefonu zorunludur."
    );
    expect(validateGuestCheckoutForm({ ...validForm, phone: "0532 123 45 67" }).phone).toBeUndefined();
  });

  it("requires a name but accepts a single word", () => {
    expect(validateGuestCheckoutForm({ ...validForm, fullName: "  " }).fullName).toBe(
      "Ad soyad zorunludur."
    );
    expect(validateGuestCheckoutForm({ ...validForm, fullName: "Ayşe" }).fullName).toBeUndefined();
  });
});

describe("isValidEmail", () => {
  it.each([
    ["ali@example.com", true],
    ["ali.veli@mail.example.com.tr", true],
    ["ali@example", false],
    ["ali example@x.com", false],
    ["@example.com", false],
    ["ali@.com", false],
  ])("%s → %s", (value, expected) => {
    expect(isValidEmail(value)).toBe(expected);
  });
});

describe("normaliseGuestPhone", () => {
  it("normalises 05xx and +90 5xx to +905xx", () => {
    expect(normaliseGuestPhone("0532 123 45 67")).toBe("+905321234567");
    expect(normaliseGuestPhone("+90 532 123 45 67")).toBe("+905321234567");
    expect(normaliseGuestPhone("5321234567")).toBe("+905321234567");
  });

  it("returns empty for landlines and garbage", () => {
    expect(normaliseGuestPhone("0274 123 45 67")).toBe("");
    expect(normaliseGuestPhone("12")).toBe("");
  });
});

describe("shouldDropCouponForGuest", () => {
  it("drops a leftover coupon only for guest checkouts", () => {
    const coupon = { code: "YAZ10" };
    expect(shouldDropCouponForGuest("guest", coupon)).toBe(true);
    expect(shouldDropCouponForGuest("guest-choice", coupon)).toBe(true);
    expect(shouldDropCouponForGuest("authenticated", coupon)).toBe(false);
    expect(shouldDropCouponForGuest("checking", coupon)).toBe(false);
    expect(shouldDropCouponForGuest("guest", null)).toBe(false);
  });
});
