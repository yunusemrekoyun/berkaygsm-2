import { beforeEach, describe, expect, it, vi } from "vitest";
import mongoose from "mongoose";

vi.mock("../../models/StockItem.js", async () => {
  const { createMemoryModel } = await import("../../testing/memoryModel.js");
  const model = createMemoryModel({ name: "StockItem" });
  model.insertMany = vi.fn(async (docs) => docs.map((doc) => model.insert(doc)));
  return { default: model };
});
const runInMongoTransaction = vi.fn(async (work) => work(null, { atomic: false }));
vi.mock("../../db/transaction.js", () => ({ runInMongoTransaction }));
vi.mock("../adminNotificationService.js", () => ({
  maybeCreateLowStockNotification: vi.fn(async () => null),
}));

const StockItem = (await import("../../models/StockItem.js")).default;
const { syncProductStockRows, assertProductStockSkusFree } = await import(
  "./productStockService.js"
);

const PRODUCT_ID = new mongoose.Types.ObjectId();
const OTHER_ID = new mongoose.Types.ObjectId();

function seedRow(overrides = {}) {
  return StockItem.insert({
    ownerModel: "Product",
    owner: PRODUCT_ID,
    comboKey: "p|siyah||",
    color: "Siyah",
    size: null,
    attributeValue: null,
    qtyOnHand: 4,
    sku: "SKU-SIYAH",
    isActive: true,
    ...overrides,
  });
}

function rowsOf(owner = PRODUCT_ID) {
  return StockItem.all().filter((row) => String(row.owner) === String(owner));
}

beforeEach(() => {
  vi.clearAllMocks();
  StockItem.reset();
});

describe("syncProductStockRows", () => {
  it("applies only the admin's change so reserved units are kept", async () => {
    // Form loaded 5; a reservation took one meanwhile (row now 4).
    const seeded = seedRow();
    await syncProductStockRows(PRODUCT_ID, [
      { color: "Siyah", qtyOnHand: 7, originalQtyOnHand: 5 },
    ]);
    const [row] = rowsOf();
    expect(String(row._id)).toBe(String(seeded._id));
    expect(row.qtyOnHand).toBe(6);
    expect(row.sku).toBe("SKU-SIYAH");
  });

  it("leaves quantity untouched when the submitted value did not change", async () => {
    seedRow();
    await syncProductStockRows(PRODUCT_ID, [
      { color: "Siyah", qtyOnHand: 5, originalQtyOnHand: 5, note: "raf 2" },
    ]);
    const [row] = rowsOf();
    expect(row.qtyOnHand).toBe(4);
    expect(row.note).toBe("raf 2");
  });

  it("never takes a row below zero", async () => {
    seedRow({ qtyOnHand: 1 });
    await syncProductStockRows(PRODUCT_ID, [
      { color: "Siyah", qtyOnHand: 0, originalQtyOnHand: 5 },
    ]);
    expect(rowsOf()[0].qtyOnHand).toBe(0);
  });

  it("sets absolute quantities for old clients, inserts new combos and removes dropped ones", async () => {
    seedRow();
    seedRow({ comboKey: "p|beyaz||", color: "Beyaz", sku: "SKU-BEYAZ" });
    await syncProductStockRows(PRODUCT_ID, [
      { color: "Siyah", qtyOnHand: 9 },
      { color: "Kırmızı", qtyOnHand: 2, originalQtyOnHand: 0 },
    ]);
    const rows = rowsOf().sort((a, b) => a.comboKey.localeCompare(b.comboKey));
    expect(rows.map((row) => [row.comboKey, row.qtyOnHand])).toEqual([
      ["p|kırmızı||", 2],
      ["p|siyah||", 9],
    ]);
  });

  it("rejects a SKU of another product before touching any row", async () => {
    seedRow();
    StockItem.insert({
      ownerModel: "Product",
      owner: OTHER_ID,
      comboKey: "p|||",
      qtyOnHand: 1,
      sku: "DUP1",
    });
    await expect(
      syncProductStockRows(PRODUCT_ID, [{ qtyOnHand: 10, sku: "dup1" }])
    ).rejects.toMatchObject({ status: 400, message: "SKU zaten kullanılıyor: DUP1" });
    expect(rowsOf()).toHaveLength(1);
    expect(rowsOf()[0].qtyOnHand).toBe(4);
  });

  it("rejects a SKU repeated inside the submitted rows", async () => {
    await expect(
      assertProductStockSkusFree(PRODUCT_ID, [
        { color: "A", sku: "X1" },
        { color: "B", sku: "x1" },
      ])
    ).rejects.toMatchObject({ status: 400 });
  });

  it("turns a duplicate-key write error into a Turkish 400", async () => {
    StockItem.insertMany.mockRejectedValueOnce(
      Object.assign(new Error("E11000 duplicate key error index: sku_1"), { code: 11000 })
    );
    await expect(
      syncProductStockRows(PRODUCT_ID, [{ color: "Yeşil", qtyOnHand: 1 }])
    ).rejects.toMatchObject({ status: 400, message: "SKU zaten kullanılıyor" });
    expect(runInMongoTransaction).toHaveBeenCalled();
  });
});
