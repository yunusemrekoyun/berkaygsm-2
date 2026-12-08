import { describe, expect, it } from "vitest";
import { toSameOriginPath } from "./safeRedirect.js";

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
