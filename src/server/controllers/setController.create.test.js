// Creating a set answers 201 with the saved set (admin-only route).
import { describe, expect, it, vi } from "vitest";

const saved = vi.hoisted(() => ({ docs: [] }));

vi.mock("../models/Set.js", () => {
  class FakeSet {
    constructor(fields) {
      Object.assign(this, fields);
      this._id = "651111111111111111111111";
      saved.docs.push(this);
    }
    set(key, value) {
      this[key] = value;
    }
    async save() {
      return this;
    }
    async populate() {
      return this;
    }
  }
  return { default: FakeSet };
});
vi.mock("../models/Product.js", () => ({ default: { findById: vi.fn() } }));
vi.mock("../models/Category.js", () => ({ default: { exists: vi.fn() } }));
vi.mock("../utils/stockItemHelpers.js", () => ({
  hydrateProductsWithInventory: vi.fn(async () => {}),
}));

const { createSet } = await import("./setController.js");

function makeRes() {
  return {
    statusCode: 200,
    payload: undefined,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.payload = payload;
      return this;
    },
  };
}

describe("createSet", () => {
  it("returns 201 with the new set for an admin", async () => {
    const res = makeRes();
    await createSet(
      {
        query: {},
        body: { name: "Yeni Set", price: 150 },
        files: [],
        user: { role: "admin" },
      },
      res
    );
    expect(res.statusCode).toBe(201);
    expect(res.payload?.set?.name).toBe("Yeni Set");
    expect(res.payload?.set?.price).toBe(150);
    expect(saved.docs).toHaveLength(1);
  });
});
