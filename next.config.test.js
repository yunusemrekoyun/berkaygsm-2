import { describe, expect, it } from "vitest";
import nextConfig, {
  buildImageRemotePatterns,
  buildNoindexHeaderRules,
} from "./next.config.js";

describe("next.config images.remotePatterns", () => {
  it("restricts Cloudinary to https and our cloud path", () => {
    expect(buildImageRemotePatterns("ceplife")).toEqual([
      {
        protocol: "https",
        hostname: "res.cloudinary.com",
        pathname: "/ceplife/**",
      },
    ]);
  });

  it("falls back to the https host when the cloud name is unset", () => {
    expect(buildImageRemotePatterns("")).toEqual([
      { protocol: "https", hostname: "res.cloudinary.com" },
    ]);
    expect(buildImageRemotePatterns(undefined)).toEqual([
      { protocol: "https", hostname: "res.cloudinary.com" },
    ]);
  });

  it("ignores cloud names that are not a single path segment", () => {
    expect(buildImageRemotePatterns("../evil/**")).toEqual([
      { protocol: "https", hostname: "res.cloudinary.com" },
    ]);
  });

  it("never allows plain http in the exported config", () => {
    const patterns = nextConfig.images.remotePatterns;
    expect(patterns.length).toBeGreaterThan(0);
    for (const pattern of patterns) {
      expect(pattern.protocol).toBe("https");
    }
  });
});

describe("next.config noindex headers", () => {
  it("noindexes the whole staging host", () => {
    const rules = buildNoindexHeaderRules("staging.ceplife.com");
    const hostRule = rules.find((rule) => rule.has);
    expect(hostRule.source).toBe("/:path*");
    expect(hostRule.headers).toEqual([
      { key: "X-Robots-Tag", value: "noindex, nofollow" },
    ]);
    const matcher = new RegExp(`^${hostRule.has[0].value}$`);
    expect(matcher.test("staging.ceplife.com")).toBe(true);
    expect(matcher.test("www.ceplife.com")).toBe(false);
    expect(matcher.test("stagingxceplife.com")).toBe(false);
  });

  it("always noindexes admin and password pages", () => {
    const rules = buildNoindexHeaderRules("");
    expect(rules.map((rule) => rule.source)).toEqual(
      expect.arrayContaining(["/admin/:path*", "/forgot-password", "/reset-password"])
    );
    expect(rules.some((rule) => rule.has)).toBe(false);
  });

  it("is part of the exported headers", async () => {
    const all = await nextConfig.headers();
    expect(all.some((rule) => rule.has?.[0]?.type === "host")).toBe(true);
  });
});
