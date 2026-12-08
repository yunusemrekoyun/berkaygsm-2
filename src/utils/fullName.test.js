import { describe, expect, it } from "vitest";
import { hasFirstAndLastName, splitFullName } from "./fullName.js";

describe("splitFullName", () => {
  it("splits first name and the rest as surname", () => {
    expect(splitFullName("Ayşe Nur Yılmaz")).toEqual({
      firstName: "Ayşe",
      lastName: "Nur Yılmaz",
    });
  });

  it("ignores extra whitespace", () => {
    expect(splitFullName("  Şükrü   Çağlar ")).toEqual({
      firstName: "Şükrü",
      lastName: "Çağlar",
    });
  });

  it("never invents a surname", () => {
    expect(splitFullName("Ayşe")).toEqual({ firstName: "Ayşe", lastName: "" });
    expect(splitFullName("")).toEqual({ firstName: "", lastName: "" });
  });
});

describe("hasFirstAndLastName", () => {
  it("requires at least two words", () => {
    expect(hasFirstAndLastName("Ayşe")).toBe(false);
    expect(hasFirstAndLastName("Ayşe  ")).toBe(false);
    expect(hasFirstAndLastName("Ayşe Yılmaz")).toBe(true);
  });
});
