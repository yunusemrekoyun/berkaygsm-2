import { describe, expect, it } from "vitest";
import { loginUrlFor, toSameOriginPath } from "./safeRedirect.js";

const origin = "https://www.ceplife.com";

describe("toSameOriginPath", () => {
  it("keeps same-site paths", () => {
    expect(toSameOriginPath("/admin/orders?status=paid#top", origin)).toBe(
      "/admin/orders?status=paid#top"
    );
    expect(toSameOriginPath("/checkout", origin)).toBe("/checkout");
  });

  it("rejects other hosts", () => {
    expect(toSameOriginPath("//evil.example/login", origin)).toBeNull();
    expect(toSameOriginPath("/\\evil.example", origin)).toBeNull();
    expect(toSameOriginPath("/\t/evil.example", origin)).toBeNull();
    expect(toSameOriginPath("https://evil.example", origin)).toBeNull();
    expect(toSameOriginPath("javascript:alert(1)", origin)).toBeNull();
    expect(toSameOriginPath("", origin)).toBeNull();
  });
});

describe("loginUrlFor", () => {
  it("sends the user back to the page after login", () => {
    expect(loginUrlFor("/product/aux-kablo")).toBe(
      "/account?view=login&redirect=%2Fproduct%2Faux-kablo"
    );
    expect(loginUrlFor("/set/yaz?renk=mavi")).toBe(
      "/account?view=login&redirect=%2Fset%2Fyaz%3Frenk%3Dmavi"
    );
  });

  it("falls back to the plain login page", () => {
    expect(loginUrlFor("//evil.example")).toBe("/account?view=login");
    expect(loginUrlFor("")).toBe("/account?view=login");
    expect(loginUrlFor("/account?view=login")).toBe("/account?view=login");
  });
});
