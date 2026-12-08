import { beforeEach, describe, expect, it, vi } from "vitest";

const store = new Map();
const find = vi.fn(() => ({
  sort: () => ({
    lean: async () =>
      Array.from(store.values()).sort((a, b) => a.value.localeCompare(b.value)),
  }),
}));
const findOneAndUpdate = vi.fn(async (filter, update) => {
  store.set(filter.value, { ...update.$set });
  return update.$set;
});
const deleteOne = vi.fn(async (filter) => ({
  deletedCount: store.delete(filter.value) ? 1 : 0,
}));

vi.mock("../models/ColorName.js", () => ({
  default: { find, findOneAndUpdate, deleteOne },
}));

const connectDBForRead = vi.fn(async () => {});
vi.mock("../config/db.js", () => ({
  connectDB: vi.fn(async () => {}),
  connectDBForRead,
}));

const {
  ColorNameError,
  deleteColorName,
  ensureColorNamesRegistered,
  getColorNames,
  invalidateColorNames,
  loadColorNamesSafe,
  upsertColorName,
} = await import("./colorNameService.js");
const { formatColorLabel, registerColorNames } = await import("../../utils/colors.js");

beforeEach(() => {
  store.clear();
  find.mockClear();
  connectDBForRead.mockReset().mockResolvedValue(undefined);
  invalidateColorNames();
  registerColorNames([], { silent: true });
});

describe("colour name cache", () => {
  it("reads the list once and serves it from memory", async () => {
    store.set("#4D1821", { value: "#4D1821", labels: { tr: "Bordo", en: "" } });
    const first = await getColorNames();
    const second = await getColorNames();
    expect(first).toEqual([{ value: "#4D1821", labels: { tr: "Bordo", en: "" } }]);
    expect(second).toBe(first);
    expect(find).toHaveBeenCalledTimes(1);
    expect(formatColorLabel("#4D1821")).toBe("Bordo");
  });

  it("a write expires the cache and updates the registry at once", async () => {
    await getColorNames();
    expect(formatColorLabel("#4D1821")).toBe("Kömür Grisi");

    const list = await upsertColorName({ value: "4d1821", labels: { tr: " Bordo ", en: "Burgundy" } });
    expect(list).toEqual([{ value: "#4D1821", labels: { tr: "Bordo", en: "Burgundy" } }]);
    expect(formatColorLabel("#4D1821")).toBe("Bordo");

    await upsertColorName({ value: "#4D1821", labels: { tr: "Şarap" } });
    expect(formatColorLabel("#4D1821")).toBe("Şarap");

    await deleteColorName("4D1821");
    expect(formatColorLabel("#4D1821")).toBe("Kömür Grisi");
  });

  it("keeps the last known names when the database is down", async () => {
    store.set("#4D1821", { value: "#4D1821", labels: { tr: "Bordo", en: "" } });
    await getColorNames();
    invalidateColorNames();
    connectDBForRead.mockRejectedValue(new Error("down"));
    await expect(loadColorNamesSafe()).resolves.toEqual([]);
    await ensureColorNamesRegistered();
    expect(formatColorLabel("#4D1821")).toBe("Bordo");
  });
});

describe("colour name writes", () => {
  it("rejects palette colours, bad codes and a missing Turkish name", async () => {
    await expect(upsertColorName({ value: "#FFFFFF", labels: { tr: "Beyaz" } })).rejects.toBeInstanceOf(
      ColorNameError
    );
    await expect(upsertColorName({ value: "#12", labels: { tr: "X" } })).rejects.toThrow(
      "Geçerli bir renk kodu gerekli"
    );
    await expect(upsertColorName({ value: "#4D1821", labels: { en: "Burgundy" } })).rejects.toThrow(
      "Türkçe renk adı zorunlu"
    );
    expect(findOneAndUpdate).not.toHaveBeenCalled();
  });

  it("deleting an unknown name is a 404", async () => {
    await expect(deleteColorName("4D1821")).rejects.toMatchObject({ status: 404 });
  });
});
