import { describe, expect, it } from "vitest";
import Category from "../models/Category.js";
import Product from "../models/Product.js";
import SetModel from "../models/Set.js";
import { toNFC } from "./unicodeText.js";

const NAME = "20W PD ÇIKIŞLI HIZLI ŞARJ ADAPTÖR";
const DECOMPOSED = NAME.normalize("NFD");

describe("toNFC", () => {
  it("composes decomposed text and leaves other values alone", () => {
    expect(DECOMPOSED).not.toBe(NAME);
    expect(toNFC(DECOMPOSED)).toBe(NAME);
    expect(toNFC(NAME)).toBe(NAME);
    expect(toNFC(undefined)).toBeUndefined();
    expect(toNFC(null)).toBeNull();
  });
});

describe("product, set and category names are stored composed", () => {
  it("normalises the name and the translated names", () => {
    for (const Model of [Product, SetModel, Category]) {
      const doc = new Model({
        name: ` ${DECOMPOSED} `,
        translations: { en: { name: DECOMPOSED } },
      });
      expect(doc.name).toBe(NAME);
      expect(doc.translations?.en?.name).toBe(NAME);
    }
  });
});
