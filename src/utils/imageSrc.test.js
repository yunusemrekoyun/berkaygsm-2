import { existsSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PLACEHOLDER_IMAGE, resolveImageSrc } from "./imageSrc.js";

describe("PLACEHOLDER_IMAGE", () => {
  it("points to a file that exists in public/", () => {
    expect(
      existsSync(path.join(process.cwd(), "public", PLACEHOLDER_IMAGE))
    ).toBe(true);
  });
});

describe("resolveImageSrc", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("returns valid string paths as-is", () => {
    expect(resolveImageSrc("/cat-1.jpg")).toBe("/cat-1.jpg");
    expect(resolveImageSrc("https://example.com/a.jpg")).toBe(
      "https://example.com/a.jpg"
    );
  });

  it("extracts image URLs from media objects", () => {
    expect(
      resolveImageSrc({
        url: "https://res.cloudinary.com/demo/image/upload/v1/sample.jpg",
      })
    ).toBe("https://res.cloudinary.com/demo/image/upload/v1/sample.jpg");
  });

  it("rejects invalid object-like strings and unsupported relative paths", () => {
    expect(resolveImageSrc("[object Object]")).toBe(null);
    expect(resolveImageSrc("cat-1.jpg")).toBe(null);
    expect(resolveImageSrc({ nope: true })).toBe(null);
  });

  it("rewrites managed media urls to the configured local media origin", () => {
    vi.stubEnv("NEXT_PUBLIC_MEDIA_BASE_URL", "http://127.0.0.1:4000");

    expect(
      resolveImageSrc("https://media.ceplife.com/heroes/demo/card.webp")
    ).toBe("http://127.0.0.1:4000/heroes/demo/card.webp");
  });
});
