import { describe, expect, it, vi } from "vitest";
import { syncProductStocks } from "./productStockSync.js";

function fakeApi({ replaceError = null, existing = [] } = {}) {
  return {
    replace: vi.fn(async () => {
      if (replaceError) throw replaceError;
      return { ok: true };
    }),
    listByOwner: vi.fn(async () => ({ items: existing })),
    upsert: vi.fn(async () => ({})),
    helpers: { forProduct: (row) => row },
  };
}

const lines = [{ color: "Siyah", size: null, attributeValue: null, qtyOnHand: 0 }];
const original = [{ color: "Siyah", size: null, attributeValue: null, stock: 3 }];

describe("syncProductStocks", () => {
  it("rethrows a server rejection so the form shows a warning", async () => {
    const error = Object.assign(new Error("SKU zaten kullanılıyor"), { status: 400 });
    const api = fakeApi({ replaceError: error, existing: [{ qtyOnHand: 3 }] });
    await expect(syncProductStocks("p1", lines, original, { api })).rejects.toThrow("SKU zaten kullanılıyor");
    expect(api.upsert).not.toHaveBeenCalled();
  });

  it("rethrows a server error (5xx) too", async () => {
    const api = fakeApi({ replaceError: Object.assign(new Error("boom"), { status: 500 }) });
    await expect(syncProductStocks("p1", lines, original, { api })).rejects.toThrow("boom");
  });

  it("does not claim success when the save got no answer and rows already exist", async () => {
    const error = Object.assign(new Error("Ağ hatası"), { status: 0 });
    const api = fakeApi({ replaceError: error, existing: [{ qtyOnHand: 3 }] });
    await expect(syncProductStocks("p1", lines, original, { api })).rejects.toThrow("Ağ hatası");
  });

  it("recovers row by row when the save got no answer and no rows exist", async () => {
    const api = fakeApi({ replaceError: Object.assign(new Error("Ağ hatası"), { status: 0 }) });
    const result = await syncProductStocks("p1", lines, null, { api });
    expect(result).toMatchObject({ ok: true, recovered: true });
    expect(api.upsert).toHaveBeenCalledTimes(1);
  });

  it("reports success after a normal save", async () => {
    const api = fakeApi({ existing: [{ qtyOnHand: 0 }] });
    await expect(syncProductStocks("p1", lines, original, { api })).resolves.toMatchObject({ ok: true, count: 1 });
  });
});
