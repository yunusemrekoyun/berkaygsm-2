import path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  assertSafePublicId,
  getFolderPrefixes,
  isAllowedMediaUrl,
  isMediaUrlForPublicId,
  isSafePublicId,
  resolveAssetPath,
  resolveInsideRoot,
} from "./assetId.js";

const TRAVERSAL_IDS = [
  "..",
  "../..",
  "../../etc",
  "a/../../b",
  "avatars/../../b",
  "avatars/..",
  "./avatars/x",
  "/etc",
  "/etc/passwd",
  "..\\x",
  "avatars\\..\\..\\x",
  "%2e%2e",
  "%2e%2e%2f%2e%2e",
  "..%2F..%2Freleases",
  "avatars/%2e%2e/x",
  "avatars/x\0",
  "avatars//x",
  "avatars/x/",
  "",
  "C:\\Windows",
  "avatars/x y",
  "avatars/...",
];

const ENV_KEYS = [
  "MEDIA_PUBLIC_BASE_URL",
  "NEXT_PUBLIC_MEDIA_BASE_URL",
  "CLOUDINARY_CLOUD_NAME",
  "CLOUDINARY_UPLOAD_FOLDER",
];
let savedEnv = {};

beforeEach(() => {
  savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  process.env.MEDIA_PUBLIC_BASE_URL = "https://ceplife.test/media";
  process.env.CLOUDINARY_CLOUD_NAME = "demo-cloud";
  delete process.env.CLOUDINARY_UPLOAD_FOLDER;
});

afterEach(() => {
  ENV_KEYS.forEach((key) => {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  });
});

describe("assertSafePublicId", () => {
  it.each(TRAVERSAL_IDS)("rejects unsafe id %j", (id) => {
    expect(() => assertSafePublicId(id)).toThrow();
    expect(isSafePublicId(id)).toBe(false);
  });

  it("rejects non-string and overly long ids", () => {
    expect(isSafePublicId(null)).toBe(false);
    expect(isSafePublicId({ toString: () => "a" })).toBe(false);
    expect(isSafePublicId(`a/${"x".repeat(400)}`)).toBe(false);
  });

  it.each([
    "avatars/0123456789abcdef01234567",
    "products/abc-def_1.2",
    "berkaygsm/products/kılıf_şık",
    "media/x",
  ])("accepts legit id %j", (id) => {
    expect(assertSafePublicId(id)).toBe(id);
  });

  it("enforces folder prefixes for both local and cloudinary layouts", () => {
    expect(isSafePublicId("avatars/abc", { folder: "avatars" })).toBe(true);
    expect(isSafePublicId("berkaygsm/avatars/abc", { folder: "avatars" })).toBe(
      true,
    );
    expect(isSafePublicId("products/abc", { folder: "avatars" })).toBe(false);
    expect(isSafePublicId("avatars", { folder: "avatars" })).toBe(false);
    expect(isSafePublicId("avatarsx/abc", { folder: "avatars" })).toBe(false);
    expect(isSafePublicId("avatars/../x", { folder: "avatars" })).toBe(false);
    expect(
      isSafePublicId("custom/abc", { allowedPrefixes: ["custom"] }),
    ).toBe(true);
    expect(getFolderPrefixes("avatars")).toEqual([
      "avatars/",
      "berkaygsm/avatars/",
    ]);
  });
});

describe("resolveInsideRoot", () => {
  const root = path.resolve("/srv/ceplife/media");

  it("resolves paths strictly inside root", () => {
    expect(resolveInsideRoot(root, "avatars", "abc")).toBe(
      path.join(root, "avatars", "abc"),
    );
  });

  it.each([
    [".."],
    ["..", "..", "releases"],
    ["a", "..", "..", "b"],
    ["/etc"],
    [""],
    ["."],
    ["avatars", ".."],
  ])("rejects escape attempt %j", (...segments) => {
    expect(() => resolveInsideRoot(root, ...segments)).toThrow();
  });

  it("rejects sibling directories sharing the root prefix", () => {
    expect(() => resolveInsideRoot(root, "..", "media-evil", "x")).toThrow();
  });

  it("resolveAssetPath validates the id before resolving", () => {
    expect(resolveAssetPath(root, "avatars/abc")).toBe(
      path.join(root, "avatars", "abc"),
    );
    TRAVERSAL_IDS.forEach((id) => {
      expect(() => resolveAssetPath(root, id)).toThrow();
    });
  });
});

describe("media url checks", () => {
  it("accepts our media origin and cloudinary account only", () => {
    expect(
      isAllowedMediaUrl("https://ceplife.test/media/avatars/abc/card.webp"),
    ).toBe(true);
    expect(
      isAllowedMediaUrl(
        "https://res.cloudinary.com/demo-cloud/image/upload/v1/berkaygsm/avatars/abc.jpg",
      ),
    ).toBe(true);
    expect(isAllowedMediaUrl("https://evil.test/media/avatars/abc/x.webp")).toBe(
      false,
    );
    expect(isAllowedMediaUrl("https://ceplife.test/other/abc.webp")).toBe(false);
    expect(
      isAllowedMediaUrl("https://res.cloudinary.com/other-cloud/image/upload/x.jpg"),
    ).toBe(false);
    expect(isAllowedMediaUrl("javascript:alert(1)")).toBe(false);
    expect(isAllowedMediaUrl("https://ceplife.test@evil.test/media/a/b")).toBe(
      false,
    );
    expect(isAllowedMediaUrl("not a url")).toBe(false);
  });

  it("rejects cloudinary urls when no cloud name is configured", () => {
    delete process.env.CLOUDINARY_CLOUD_NAME;
    expect(
      isAllowedMediaUrl(
        "https://res.cloudinary.com/demo-cloud/image/upload/v1/a/b.jpg",
      ),
    ).toBe(false);
  });

  it("binds url to publicId", () => {
    expect(
      isMediaUrlForPublicId(
        "https://ceplife.test/media/avatars/abc/original.jpg",
        "avatars/abc",
      ),
    ).toBe(true);
    expect(
      isMediaUrlForPublicId(
        "https://ceplife.test/media/avatars/other/original.jpg",
        "avatars/abc",
      ),
    ).toBe(false);
    expect(
      isMediaUrlForPublicId(
        "https://res.cloudinary.com/demo-cloud/image/upload/v1/berkaygsm/avatars/abc.jpg",
        "berkaygsm/avatars/abc",
      ),
    ).toBe(true);
    expect(
      isMediaUrlForPublicId(
        "https://res.cloudinary.com/demo-cloud/image/upload/v1/berkaygsm/avatars/abcdef.jpg",
        "berkaygsm/avatars/abc",
      ),
    ).toBe(false);
  });
});
