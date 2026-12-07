import { describe, expect, it } from "vitest";
import {
  parseRemoveImageIds,
  planProductImageRemoval,
} from "./productImageRemoval.js";

describe("parseRemoveImageIds", () => {
  it("accepts arrays, JSON strings and comma lists", () => {
    expect(parseRemoveImageIds(["a", " b ", "", "a"])).toEqual(["a", "b"]);
    expect(parseRemoveImageIds('["x","y"]')).toEqual(["x", "y"]);
    expect(parseRemoveImageIds("x, y ,z")).toEqual(["x", "y", "z"]);
    expect(parseRemoveImageIds(undefined)).toEqual([]);
    expect(parseRemoveImageIds("")).toEqual([]);
  });
});

describe("planProductImageRemoval", () => {
  const images = [
    { publicId: "products/a.webp", url: "/media/products/a.webp" },
    { publicId: "ceplife/products/b", url: "https://res.cloudinary.com/x/b" },
    { publicId: "legacy/c", url: "/media/legacy/c" },
  ];

  it("ignores ids that do not belong to the product", () => {
    const plan = planProductImageRemoval(images, [
      "avatars/someone.webp",
      "products/other-product.webp",
      "../../etc/passwd",
    ]);
    expect(plan.removedIds).toEqual([]);
    expect(plan.deletableIds).toEqual([]);
    expect(plan.kept).toHaveLength(3);
  });

  it("removes own images and only deletes files under products/", () => {
    const plan = planProductImageRemoval(images, ["products/a.webp", "legacy/c"]);
    expect(plan.removedIds).toEqual(["products/a.webp", "legacy/c"]);
    expect(plan.deletableIds).toEqual(["products/a.webp"]);
    expect(plan.kept.map((img) => img.publicId)).toEqual(["ceplife/products/b"]);
  });

  it("refuses unsafe ids even when stored on the product", () => {
    const plan = planProductImageRemoval(
      [{ publicId: "products/../avatars/x" }],
      ["products/../avatars/x"]
    );
    expect(plan.removedIds).toEqual(["products/../avatars/x"]);
    expect(plan.deletableIds).toEqual([]);
  });
});
