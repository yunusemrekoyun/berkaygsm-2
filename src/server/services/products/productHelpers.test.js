import { describe, expect, it } from "vitest";
import {
  isId,
  normalizeArray,
  parseBool,
  parseCustomAttributeInput,
} from "./productInput.js";
import { orderProductImages, parseImageOrder } from "./productMediaService.js";
import { parseStockRows } from "./productStockService.js";
import { stripInternalInventoryFields } from "./productPresenter.js";

describe("product input parsers", () => {
  it("normalizes list fields from arrays, JSON and comma strings", () => {
    expect(normalizeArray([" a ", "", 3])).toEqual(["a", "3"]);
    expect(normalizeArray('["#000", " red "]')).toEqual(["#000", "red"]);
    expect(normalizeArray("kırmızı, mavi,")).toEqual(["kırmızı", "mavi"]);
    expect(normalizeArray(null)).toEqual([]);
  });

  it("parses booleans with a default", () => {
    expect(parseBool(undefined)).toBe(true);
    expect(parseBool(undefined, false)).toBe(false);
    expect(parseBool("on")).toBe(true);
    expect(parseBool("false")).toBe(false);
  });

  it("recognizes ObjectId strings only", () => {
    expect(isId("64b000000000000000000001")).toBe(true);
    expect(isId("slug-name")).toBe(false);
    expect(isId(123)).toBe(false);
  });

  it("parses custom attributes from objects and JSON strings", () => {
    expect(parseCustomAttributeInput('{"title":" Renk ","values":"a,b","show":1}')).toEqual({
      title: "Renk",
      values: ["a", "b"],
      show: true,
    });
    expect(parseCustomAttributeInput(undefined)).toEqual({
      title: "",
      values: [],
      show: false,
    });
    expect(() => parseCustomAttributeInput("{bad")).toThrow();
  });
});

describe("product image ordering", () => {
  it("parses order tokens", () => {
    expect(parseImageOrder('["existing:a","new:0"]')).toEqual(["existing:a", "new:0"]);
    expect(parseImageOrder(["new:1,existing:b"])).toEqual(["new:1", "existing:b"]);
    expect(parseImageOrder("[bad]")).toEqual([]);
    expect(parseImageOrder(undefined)).toEqual([]);
  });

  it("orders existing and new images by token, appending the rest", () => {
    const existing = [{ publicId: "a" }, { publicId: "b" }];
    const added = [{ publicId: "n0" }, { publicId: "n1" }];
    expect(orderProductImages(existing, added, [])).toEqual([...existing, ...added]);
    expect(
      orderProductImages(existing, added, ["new:1", "existing:b", "missing"]).map(
        (image) => image.publicId
      )
    ).toEqual(["n1", "b", "a", "n0"]);
  });
});

describe("parseStockRows", () => {
  it("distinguishes missing, empty, valid and invalid input", () => {
    expect(parseStockRows(undefined)).toEqual({
      provided: false,
      valid: true,
      explicitEmpty: false,
      rows: [],
    });
    expect(parseStockRows([])).toMatchObject({ provided: true, explicitEmpty: true });
    expect(parseStockRows([{ color: "red" }]).rows).toEqual([{ color: "red" }]);
    expect(parseStockRows(['[{"size":"M"}]', '{"size":"L"}']).rows).toEqual([
      { size: "M" },
      { size: "L" },
    ]);
    expect(parseStockRows(JSON.stringify(JSON.stringify([{ a: 1 }]))).rows).toEqual([
      { a: 1 },
    ]);
    expect(parseStockRows("nope").valid).toBe(false);
    expect(parseStockRows([1]).valid).toBe(false);
  });
});

describe("stripInternalInventoryFields", () => {
  it("drops admin-only inventory fields and __v", () => {
    expect(
      stripInternalInventoryFields({
        __v: 1,
        inventory: [{ stockItemId: "x", sku: "S", note: "n", qtyOnHand: 2 }],
      })
    ).toEqual({ inventory: [{ qtyOnHand: 2 }] });
  });
});
