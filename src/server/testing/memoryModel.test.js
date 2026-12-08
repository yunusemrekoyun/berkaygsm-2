import { describe, it, expect } from "vitest";
import { createMemoryModel } from "./memoryModel.js";

describe("memoryModel timestamps", () => {
  it("gives every insert a strictly increasing createdAt", async () => {
    const Model = createMemoryModel({ name: "Stamp" });
    const docs = [];
    for (let i = 0; i < 50; i += 1) docs.push(await Model.create({ n: i }));
    for (let i = 1; i < docs.length; i += 1) {
      expect(new Date(docs[i].createdAt).getTime()).toBeGreaterThan(new Date(docs[i - 1].createdAt).getTime());
    }
  });
});
