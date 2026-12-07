import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  extractAssetList,
  extractSingleAsset,
  normalizeAssetPayload,
} from "./uploadPayload.js";

const ENV_KEYS = [
  "MEDIA_PUBLIC_BASE_URL",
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

const localAvatar = {
  url: "https://ceplife.test/media/avatars/0123456789abcdef01234567/original.jpg",
  publicId: "avatars/0123456789abcdef01234567",
  width: 10,
  height: 20,
  format: "jpg",
};

describe("normalizeAssetPayload", () => {
  it("accepts a legit local asset in the expected folder", () => {
    expect(
      normalizeAssetPayload(localAvatar, { folder: "avatars" }),
    ).toMatchObject({
      url: localAvatar.url,
      publicId: localAvatar.publicId,
      width: 10,
      height: 20,
    });
  });

  it("accepts a legit cloudinary asset in the expected folder", () => {
    const asset = {
      secure_url:
        "https://res.cloudinary.com/demo-cloud/image/upload/v1/berkaygsm/avatars/abc.jpg",
      public_id: "berkaygsm/avatars/abc",
    };
    expect(extractSingleAsset(asset, { folder: "avatars" })).toMatchObject({
      publicId: "berkaygsm/avatars/abc",
    });
  });

  it.each(["../..", "a/../../b", "/etc", "..\\x", "%2e%2e", "avatars/../.."])(
    "rejects traversal publicId %j",
    (publicId) => {
      expect(
        normalizeAssetPayload({ url: localAvatar.url, publicId }),
      ).toBeNull();
      expect(
        extractSingleAsset(JSON.stringify({ url: "x", publicId }), {
          folder: "avatars",
        }),
      ).toBeNull();
    },
  );

  it("rejects assets outside the expected folder", () => {
    const productAsset = {
      url: "https://ceplife.test/media/products/abc/original.jpg",
      publicId: "products/abc",
    };
    expect(normalizeAssetPayload(productAsset, { folder: "avatars" })).toBeNull();
    expect(
      normalizeAssetPayload(productAsset, { folder: "products" }),
    ).not.toBeNull();
  });

  it("rejects foreign or mismatched urls", () => {
    expect(
      normalizeAssetPayload(
        { ...localAvatar, url: "https://evil.test/media/avatars/x/original.jpg" },
        { folder: "avatars" },
      ),
    ).toBeNull();
    expect(
      normalizeAssetPayload(
        {
          ...localAvatar,
          url: "https://ceplife.test/media/avatars/other/original.jpg",
        },
        { folder: "avatars" },
      ),
    ).toBeNull();
    expect(
      normalizeAssetPayload({ ...localAvatar, url: "x" }, { folder: "avatars" }),
    ).toBeNull();
  });

  it("drops untrusted posterUrl but keeps trusted ones", () => {
    expect(
      normalizeAssetPayload({ ...localAvatar, posterUrl: "https://evil.test/p.webp" })
        .posterUrl,
    ).toBeUndefined();
    const poster =
      "https://ceplife.test/media/avatars/0123456789abcdef01234567/poster.webp";
    expect(
      normalizeAssetPayload({ ...localAvatar, posterUrl: poster }).posterUrl,
    ).toBe(poster);
  });

  it("filters invalid entries out of lists", () => {
    const list = extractAssetList(
      JSON.stringify([localAvatar, { url: localAvatar.url, publicId: "../.." }]),
      { folder: "avatars" },
    );
    expect(list).toHaveLength(1);
    expect(list[0].publicId).toBe(localAvatar.publicId);
  });
});
