import { describe, expect, it } from "vitest";
import { buildUserFilter } from "./userPresenter.js";

describe("buildUserFilter", () => {
  it("defaults to active users when no status is provided", () => {
    expect(buildUserFilter({})).toMatchObject({ isDeleted: false });
  });

  it("includes deleted users when status is all and includeDeleted is true", () => {
    expect(
      buildUserFilter({ status: "all", includeDeleted: true })
    ).not.toHaveProperty("isDeleted");
  });

  it("filters only active users when status is active", () => {
    expect(
      buildUserFilter({ status: "active", includeDeleted: true })
    ).toMatchObject({ isDeleted: false });
  });

  it("filters only deleted users when status is deleted", () => {
    expect(buildUserFilter({ status: "deleted" })).toMatchObject({
      isDeleted: true,
    });
  });

  it("matches Turkish dotted/dotless i in either case and escapes input", () => {
    const filter = buildUserFilter({ search: "iğdeli (" });
    const cond = filter.$or[0].firstName;
    const re = new RegExp(cond.$regex, cond.$options);
    expect(re.test("Şükrü İğdeli (")).toBe(true);
    expect(filter.$or.map((c) => Object.keys(c)[0])).toEqual([
      "firstName",
      "lastName",
      "email",
      "phone",
    ]);
  });

  it("adds no search clause for blank input", () => {
    expect(buildUserFilter({ search: "   " })).not.toHaveProperty("$or");
  });
});
