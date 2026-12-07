import { promises as fs } from "fs";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { localProvider } from "./localProvider.js";
import { deleteMediaAsset, deleteMediaResource } from "../provider.js";
import { deleteFromCloudinary } from "../../utils/cloudinaryUpload.js";

const TRAVERSAL_IDS = [
  "..",
  "../..",
  "a/../../b",
  "avatars/../..",
  "/etc",
  "..\\x",
  "%2e%2e",
  "..%2F..%2Freleases",
  "avatars/x\0",
];

let sandbox;
let mediaRoot;
let outsideFile;
let savedEnv;

beforeEach(async () => {
  savedEnv = {
    MEDIA_ROOT_DIR: process.env.MEDIA_ROOT_DIR,
    MEDIA_DRIVER: process.env.MEDIA_DRIVER,
  };
  sandbox = await fs.mkdtemp(path.join(os.tmpdir(), "ceplife-media-"));
  mediaRoot = path.join(sandbox, "media");
  await fs.mkdir(path.join(mediaRoot, "avatars", "abc"), { recursive: true });
  await fs.writeFile(path.join(mediaRoot, "avatars", "abc", "meta.json"), "{}");
  outsideFile = path.join(sandbox, "secret.env");
  await fs.writeFile(outsideFile, "SECRET=1");
  process.env.MEDIA_ROOT_DIR = mediaRoot;
  process.env.MEDIA_DRIVER = "local";
});

afterEach(async () => {
  vi.restoreAllMocks();
  Object.entries(savedEnv).forEach(([key, value]) => {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  });
  await fs.rm(sandbox, { recursive: true, force: true });
});

function expectRmNeverOutsideRoot(rmSpy) {
  rmSpy.mock.calls.forEach(([target]) => {
    expect(path.resolve(String(target)).startsWith(mediaRoot + path.sep)).toBe(
      true,
    );
  });
}

describe("localProvider path safety", () => {
  it.each(TRAVERSAL_IDS)(
    "deleteAsset rejects %j without calling fs.rm",
    async (id) => {
      const rmSpy = vi.spyOn(fs, "rm");
      await expect(localProvider.deleteAsset(id)).rejects.toThrow();
      await expect(localProvider.deleteResource(id)).rejects.toThrow();
      expect(rmSpy).not.toHaveBeenCalled();
      await expect(fs.readFile(outsideFile, "utf8")).resolves.toBe("SECRET=1");
      await expect(fs.stat(mediaRoot)).resolves.toBeTruthy();
    },
  );

  it.each(TRAVERSAL_IDS)("provider entry points reject %j", async (id) => {
    const rmSpy = vi.spyOn(fs, "rm");
    await expect(deleteMediaAsset(id)).rejects.toMatchObject({
      code: "INVALID_MEDIA_PUBLIC_ID",
      status: 400,
    });
    await expect(deleteMediaResource(id)).rejects.toMatchObject({
      status: 400,
    });
    expect(rmSpy).not.toHaveBeenCalled();
  });

  it.each(TRAVERSAL_IDS)(
    "deleteFromCloudinary skips %j without throwing",
    async (id) => {
      const rmSpy = vi.spyOn(fs, "rm");
      await expect(deleteFromCloudinary(id)).resolves.toEqual({
        result: "invalid_public_id",
      });
      expect(rmSpy).not.toHaveBeenCalled();
    },
  );

  it.each(["avatars", "products", "media"])(
    "never deletes a whole folder for single-segment id %j",
    async (id) => {
      const rmSpy = vi.spyOn(fs, "rm");
      await expect(localProvider.deleteAsset(id)).rejects.toMatchObject({
        code: "INVALID_MEDIA_PUBLIC_ID",
      });
      expect(rmSpy).not.toHaveBeenCalled();
      await expect(
        fs.stat(path.join(mediaRoot, "avatars", "abc", "meta.json")),
      ).resolves.toBeTruthy();
    },
  );

  it("does not delete a directory that is not an asset (no meta.json)", async () => {
    await fs.mkdir(path.join(mediaRoot, "products", "group", "child"), {
      recursive: true,
    });
    const rmSpy = vi.spyOn(fs, "rm");
    await expect(localProvider.deleteAsset("products/group")).resolves.toEqual({
      result: "not_found",
    });
    expect(rmSpy).not.toHaveBeenCalled();
    await expect(
      fs.stat(path.join(mediaRoot, "products", "group", "child")),
    ).resolves.toBeTruthy();
  });

  it("deletes a legit asset inside the media root", async () => {
    const rmSpy = vi.spyOn(fs, "rm");
    await expect(deleteFromCloudinary("avatars/abc")).resolves.toEqual({
      result: "ok",
    });
    expectRmNeverOutsideRoot(rmSpy);
    await expect(
      fs.stat(path.join(mediaRoot, "avatars", "abc")),
    ).rejects.toMatchObject({ code: "ENOENT" });
    await expect(fs.stat(path.join(mediaRoot, "avatars"))).resolves.toBeTruthy();
  });

  it("uploads with a traversal folder stay inside the media root", async () => {
    const rmSpy = vi.spyOn(fs, "rm");
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=",
      "base64",
    );
    const asset = await localProvider.uploadBuffer(png, {
      folder: "../../escape",
      originalName: "x.png/../../evil",
    });
    expect(asset.publicId.startsWith("escape/")).toBe(true);
    expectRmNeverOutsideRoot(rmSpy);
    await expect(
      fs.stat(path.join(mediaRoot, asset.publicId, "meta.json")),
    ).resolves.toBeTruthy();

    await fs.mkdir(path.join(mediaRoot, "media", "keep"), { recursive: true });
    const fallback = await localProvider.uploadBuffer(png, {
      publicId: "../..",
    });
    expect(fallback.publicId).toMatch(/^media\/[0-9a-f]{24}$/);
    // the whole "media" folder must not have been wiped
    await expect(
      fs.stat(path.join(mediaRoot, "media", "keep")),
    ).resolves.toBeTruthy();
    expectRmNeverOutsideRoot(rmSpy);
    await expect(fs.readFile(outsideFile, "utf8")).resolves.toBe("SECRET=1");
  });
});
