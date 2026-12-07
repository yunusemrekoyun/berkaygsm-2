import { describe, expect, it } from "vitest";
import nextConfig, { buildImageRemotePatterns } from "./next.config.js";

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
