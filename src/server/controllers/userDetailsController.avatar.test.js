import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  findOne: vi.fn(),
  exists: vi.fn(),
  deleteFromCloudinary: vi.fn(),
  uploadBufferToCloudinary: vi.fn(),
}));

vi.mock("../models/UserDetails.js", () => ({
  default: {
    findOne: mocks.findOne,
    exists: mocks.exists,
    create: vi.fn(),
  },
}));

vi.mock("../utils/cloudinaryUpload.js", () => ({
  deleteFromCloudinary: mocks.deleteFromCloudinary,
  uploadBufferToCloudinary: mocks.uploadBufferToCloudinary,
}));

const { uploadAvatar } = await import("./userDetailsController.js");

function createRes() {
  const res = {};
  res.status = vi.fn(() => res);
  res.json = vi.fn(() => res);
  return res;
}

function createDetails(avatar) {
  return {
    _id: "details-1",
    avatar,
    save: vi.fn().mockResolvedValue(undefined),
  };
}

const ENV_KEYS = ["MEDIA_PUBLIC_BASE_URL", "MEDIA_DRIVER", "CLOUDINARY_UPLOAD_FOLDER"];
let savedEnv = {};

beforeEach(() => {
  savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  process.env.MEDIA_PUBLIC_BASE_URL = "https://ceplife.test/media";
  process.env.MEDIA_DRIVER = "local";
  delete process.env.CLOUDINARY_UPLOAD_FOLDER;
  mocks.exists.mockResolvedValue(null);
  mocks.deleteFromCloudinary.mockResolvedValue({ result: "ok" });
  mocks.uploadBufferToCloudinary.mockResolvedValue({
    secure_url: "https://ceplife.test/media/avatars/newid/original.jpg",
    public_id: "avatars/newid",
  });
});

afterEach(() => {
  vi.clearAllMocks();
  ENV_KEYS.forEach((key) => {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  });
});

describe("uploadAvatar", () => {
  it("rejects a direct avatar payload with a traversal publicId", async () => {
    const details = createDetails({ url: "u", publicId: "avatars/old" });
    mocks.findOne.mockResolvedValue(details);
    const res = createRes();

    await uploadAvatar(
      { userId: "u1", body: { avatar: { url: "x", publicId: "../.." } } },
      res,
    );

    expect(res.status).toHaveBeenCalledWith(400);
    expect(details.save).not.toHaveBeenCalled();
    expect(mocks.deleteFromCloudinary).not.toHaveBeenCalled();
    expect(details.avatar.publicId).toBe("avatars/old");
  });

  it("rejects a direct avatar payload from another folder", async () => {
    const details = createDetails(null);
    mocks.findOne.mockResolvedValue(details);
    const res = createRes();

    await uploadAvatar(
      {
        userId: "u1",
        body: {
          avatar: {
            url: "https://ceplife.test/media/products/abc/original.jpg",
            publicId: "products/abc",
          },
        },
      },
      res,
    );

    expect(res.status).toHaveBeenCalledWith(400);
    expect(details.save).not.toHaveBeenCalled();
  });

  it("never deletes a previous avatar whose stored publicId is unsafe", async () => {
    const details = createDetails({ url: "x", publicId: "../.." });
    mocks.findOne.mockResolvedValue(details);
    const res = createRes();

    await uploadAvatar(
      { userId: "u1", body: {}, file: { buffer: Buffer.from("img") } },
      res,
    );

    expect(details.save).toHaveBeenCalled();
    expect(details.avatar.publicId).toBe("avatars/newid");
    expect(mocks.deleteFromCloudinary).not.toHaveBeenCalled();
  });

  it("never deletes a previous avatar outside avatars/", async () => {
    const details = createDetails({ url: "x", publicId: "products/abc" });
    mocks.findOne.mockResolvedValue(details);

    await uploadAvatar(
      { userId: "u1", body: {}, file: { buffer: Buffer.from("img") } },
      createRes(),
    );

    expect(mocks.deleteFromCloudinary).not.toHaveBeenCalled();
  });

  it("does not delete a previous avatar that another user references", async () => {
    const details = createDetails({ url: "x", publicId: "avatars/shared" });
    mocks.findOne.mockResolvedValue(details);
    mocks.exists.mockResolvedValue({ _id: "other" });

    await uploadAvatar(
      { userId: "u1", body: {}, file: { buffer: Buffer.from("img") } },
      createRes(),
    );

    expect(mocks.deleteFromCloudinary).not.toHaveBeenCalled();
  });

  it("uploads, saves, then deletes a legit previous avatar", async () => {
    const details = createDetails({ url: "x", publicId: "avatars/old" });
    mocks.findOne.mockResolvedValue(details);
    const res = createRes();

    await uploadAvatar(
      { userId: "u1", body: {}, file: { buffer: Buffer.from("img") } },
      res,
    );

    expect(details.save).toHaveBeenCalled();
    expect(mocks.deleteFromCloudinary).toHaveBeenCalledWith("avatars/old");
    expect(
      details.save.mock.invocationCallOrder[0],
    ).toBeLessThan(mocks.deleteFromCloudinary.mock.invocationCallOrder[0]);
    expect(res.json).toHaveBeenCalledWith({
      avatar: expect.objectContaining({ publicId: "avatars/newid" }),
    });
  });

  it("accepts a valid direct avatar from our media origin", async () => {
    const details = createDetails(null);
    mocks.findOne.mockResolvedValue(details);
    const res = createRes();

    await uploadAvatar(
      {
        userId: "u1",
        body: {
          avatar: JSON.stringify({
            url: "https://ceplife.test/media/avatars/abc/original.jpg",
            publicId: "avatars/abc",
          }),
        },
      },
      res,
    );

    expect(details.save).toHaveBeenCalled();
    expect(details.avatar.publicId).toBe("avatars/abc");
  });
});
