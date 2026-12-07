import { describe, expect, it } from "vitest";
import {
  buildCouponPayload,
  parseBooleanInput,
  parseTargetIds,
} from "./couponPayload.js";

const PRODUCT = "64b000000000000000000001";
const USER = "64b0000000000000000000aa";

describe("parseBooleanInput", () => {
  it("accepts boolean-like values and keeps undefined", () => {
    expect(parseBooleanInput(undefined)).toBeUndefined();
    expect(parseBooleanInput("on")).toBe(true);
    expect(parseBooleanInput(0)).toBe(false);
    expect(() => parseBooleanInput("maybe", "assignNow")).toThrow(
      "assignNow alanı true/false olmalı"
    );
  });
});

describe("parseTargetIds", () => {
  it("dedupes ids and rejects invalid ones", () => {
    expect(parseTargetIds([PRODUCT, ` ${PRODUCT} `], "x")).toEqual([PRODUCT]);
    expect(() => parseTargetIds(["nope"], "targets.products")).toThrow(
      "targets.products içinde geçersiz id var"
    );
  });
});

describe("buildCouponPayload", () => {
  it("builds a public coupon with a trimmed code", () => {
    const { document, meta } = buildCouponPayload({
      code: " YAZ26 ",
      percentage: "12.345",
      targets: { products: [PRODUCT] },
    });
    expect(document).toMatchObject({
      code: "YAZ26",
      template: "manual",
      audience: "public",
      assignmentMode: "everyone",
      autoAssignNewUsers: false,
      manualUsers: [],
      percentage: 12.35,
      minSubtotal: 0,
      maxTotalUses: null,
      maxUsesPerUser: 1,
      active: true,
      targets: { products: [PRODUCT], sets: [], categories: [] },
    });
    expect(meta).toEqual({ assignmentMode: "everyone", manualUsers: [] });
  });

  it("requires a code for public coupons", () => {
    expect(() => buildCouponPayload({ percentage: 10 })).toThrow("Kupon kodu gerekli");
  });

  it("forces first purchase coupons to personal auto assignment", () => {
    const { document } = buildCouponPayload({
      template: "first_purchase",
      code: "ABCD",
      percentage: 5,
      manualUsers: [USER],
    });
    expect(document).toMatchObject({
      code: undefined,
      audience: "personal",
      assignmentMode: "everyone",
      autoAssignNewUsers: true,
      firstPurchaseOnly: true,
      manualUsers: [],
    });
  });

  it("validates template specific fields", () => {
    expect(() =>
      buildCouponPayload({ template: "winback", percentage: 5 })
    ).toThrow("Geri kazanım kuponu için winbackDays zorunlu");
    expect(() =>
      buildCouponPayload({ template: "category_specific", code: "ABCD", percentage: 5 })
    ).toThrow("Kategori özel kupon için en az bir kategori seçmelisiniz");
    expect(() =>
      buildCouponPayload({ audience: "personal", assignmentMode: "manual", percentage: 5 })
    ).toThrow("Manuel atama için en az bir kullanıcı seçmelisiniz");
    expect(() => buildCouponPayload({ code: "ABCD", percentage: 0 })).toThrow(
      "Yüzde 1-100 arasında olmalı"
    );
  });

  it("falls back to the stored coupon on update", () => {
    const existing = {
      template: "manual",
      audience: "personal",
      assignmentMode: "manual",
      manualUsers: [USER],
      percentage: 20,
      minSubtotal: 100,
      active: false,
    };
    const { document, meta } = buildCouponPayload({ description: " x " }, existing);
    expect(document).toMatchObject({
      audience: "personal",
      assignmentMode: "manual",
      autoAssignNewUsers: false,
      description: "x",
      percentage: 20,
      minSubtotal: 100,
      active: false,
      code: undefined,
    });
    expect(meta.manualUsers).toEqual([USER]);
  });
});
