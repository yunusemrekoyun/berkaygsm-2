import { describe, expect, it } from "vitest";
import {
  buildAdminOrderFilter,
  buildDateRange,
  buildOrderNumberPattern,
  buildTextPattern,
  buildUserMatchFilter,
  normalizePhoneDigits,
} from "./orderSearch.js";

function matches(pattern, value, flags = "i") {
  return new RegExp(pattern, flags).test(value);
}

function findCondition(filter, path) {
  return filter.$or.find((condition) => condition[path])?.[path];
}

describe("order number search", () => {
  it("matches partial numbers case-insensitively, ignoring dashes", () => {
    const pattern = buildOrderNumberPattern("20261021-948df");
    expect(matches(pattern, "AYY-20261021-948DF0")).toBe(true);
    expect(matches(buildOrderNumberPattern("ayy2026"), "AYY-20261021-948DF0")).toBe(true);
    expect(matches(pattern, "AYY-20261022-948DF0")).toBe(false);
  });

  it("does not match names against the hex suffix of order numbers", () => {
    expect(findCondition(buildAdminOrderFilter({ q: "Ece" }), "orderNumber")).toBeUndefined();
    expect(findCondition(buildAdminOrderFilter({ q: "Bade" }), "orderNumber")).toBeUndefined();
    expect(findCondition(buildAdminOrderFilter({ q: "948df0" }), "orderNumber")).toBeTruthy();
    expect(findCondition(buildAdminOrderFilter({ q: "AYY-" }), "orderNumber")).toBeTruthy();
  });
});

describe("text search", () => {
  it("folds Turkish letters and escapes regex characters", () => {
    expect(matches(buildTextPattern("ismail"), "İSMAİL ÖZ")).toBe(true);
    expect(matches(buildTextPattern("şükrü"), "ŞÜKRÜ")).toBe(true);
    expect(matches(buildTextPattern("a.b"), "axb")).toBe(false);
    expect(matches(buildTextPattern("a+b"), "a+b")).toBe(true);
  });

  it("searches name, e-mail and payer e-mail for text queries", () => {
    const filter = buildAdminOrderFilter({ q: "ali@example.com" });
    expect(matches(findCondition(filter, "customer.email").$regex, "ALI@example.com")).toBe(true);
    expect(findCondition(filter, "payment.payer.email")).toBeTruthy();
    expect(findCondition(filter, "customer.fullName")).toBeTruthy();
    expect(findCondition(filter, "customer.phone")).toBeUndefined();
  });

  it("adds matched registered users to the OR list", () => {
    const filter = buildAdminOrderFilter({ q: "Ayşe" }, { matchedUserIds: ["u1"] });
    expect(filter.$or).toContainEqual({ user: { $in: ["u1"] } });
  });

  it("builds a first/last name condition for full names", () => {
    const userFilter = buildUserMatchFilter("Ayşe Yılmaz");
    const combined = userFilter.$or.find((condition) => condition.firstName && condition.lastName);
    expect(matches(combined.firstName.$regex, "AYŞE")).toBe(true);
    expect(matches(combined.lastName.$regex, "YILMAZ")).toBe(true);
  });
});

describe("phone search", () => {
  it("normalises Turkish phone formats to the national number", () => {
    expect(normalizePhoneDigits("+90 532 123 45 67")).toBe("5321234567");
    expect(normalizePhoneDigits("0532 123 45 67")).toBe("5321234567");
    expect(normalizePhoneDigits("4567")).toBe("4567");
    expect(normalizePhoneDigits("12")).toBe("");
  });

  it("matches stored phones in any format", () => {
    const filter = buildAdminOrderFilter({ q: "0532 123 45 67" });
    const pattern = findCondition(filter, "customer.phone").$regex;
    expect(matches(pattern, "+905321234567", "")).toBe(true);
    expect(matches(pattern, "0532 123 45 67", "")).toBe(true);
    expect(matches(findCondition(filter, "address.phone").$regex, "(532) 123-4567", "")).toBe(true);
    expect(findCondition(filter, "customer.fullName")).toBeUndefined();
    expect(buildUserMatchFilter("05321234567")).toEqual({
      phone: { $regex: pattern },
    });
  });
});

describe("filters", () => {
  it("uses whole days in Turkey time with an inclusive end date", () => {
    const range = buildDateRange("2026-12-01", "2026-12-07");
    expect(range.$gte.toISOString()).toBe("2026-11-30T21:00:00.000Z");
    expect(range.$lt.toISOString()).toBe("2026-12-07T21:00:00.000Z");
    expect(buildDateRange("", "")).toBeNull();
    expect(buildDateRange("07.12.2026", "")).toBeNull();
  });

  it("combines status, dates and ignores unknown values", () => {
    const filter = buildAdminOrderFilter({
      status: "PAID",
      from: "2026-12-01",
      user: "not-an-id",
    });
    expect(filter.status).toBe("paid");
    expect(filter.createdAt.$gte).toBeInstanceOf(Date);
    expect(filter.user).toBeUndefined();
    expect(filter.$or).toBeUndefined();
    expect(buildAdminOrderFilter({ status: "lost" }).status).toBeUndefined();
  });
});
