import { describe, expect, it } from "vitest";
import { assignSlugWithHistory, nextPreviousSlugs } from "./slugHistory.js";

describe("nextPreviousSlugs", () => {
  it("keeps the old slug, newest first, without duplicates", () => {
    expect(nextPreviousSlugs(["eski-1"], "eski-2", "yeni")).toEqual([
      "eski-2",
      "eski-1",
    ]);
    expect(nextPreviousSlugs(["eski-1", "eski-2"], "eski-2", "yeni")).toEqual([
      "eski-2",
      "eski-1",
    ]);
  });

  it("never keeps the current slug (renaming back)", () => {
    expect(nextPreviousSlugs(["kilif-a"], "kilif-b", "kilif-a")).toEqual([
      "kilif-b",
    ]);
  });

  it("caps the history length", () => {
    const many = Array.from({ length: 40 }, (_, i) => `s-${i}`);
    expect(nextPreviousSlugs(many, "old", "new")).toHaveLength(20);
  });
});

describe("assignSlugWithHistory", () => {
  it("records the old slug on existing documents", () => {
    const doc = { isNew: false, slug: "eski", previousSlugs: [] };
    assignSlugWithHistory(doc, "yeni");
    expect(doc).toMatchObject({ slug: "yeni", previousSlugs: ["eski"] });
  });

  it("does not record anything for new documents or unchanged slugs", () => {
    const fresh = { isNew: true, slug: undefined, previousSlugs: [] };
    assignSlugWithHistory(fresh, "ilk");
    expect(fresh).toMatchObject({ slug: "ilk", previousSlugs: [] });

    const same = { isNew: false, slug: "ayni", previousSlugs: ["x"] };
    assignSlugWithHistory(same, "ayni");
    expect(same.previousSlugs).toEqual(["x"]);
  });
});
