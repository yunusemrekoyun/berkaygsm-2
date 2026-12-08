/**
 * Stock and coupon accounting on admin status changes: cancelling a paid
 * order restores the exact variant row, and an already-paid order is never
 * accounted a second time.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import mongoose from "mongoose";

const ORDER_ID = "64b000000000000000000002";
const PRODUCT_ID = new mongoose.Types.ObjectId();
let storedOrder = null;

function query(resultFn) {
  const q = {
    session: () => q,
    populate: () => q,
    select: () => q,
    lean: () => q,
    then: (resolve, reject) => Promise.resolve().then(resultFn).then(resolve, reject),
  };
  return q;
}

vi.mock("../../models/Order.js", () => ({
  default: {
    findById: vi.fn(() => query(() => storedOrder)),
    findOne: vi.fn(() => query(() => storedOrder)),
    updateOne: vi.fn(async () => ({ modifiedCount: 1 })),
  },
}));
vi.mock("../../models/StockItem.js", async () => {
  const { createMemoryModel } = await import("../../testing/memoryModel.js");
  return { default: createMemoryModel({ name: "StockItem" }) };
});
vi.mock("../../db/transaction.js", () => ({
  runInMongoTransaction: vi.fn(async (work) => work(null, { atomic: false })),
}));
vi.mock("../../utils/couponEngine.js", () => ({
  consumeCouponAfterSuccess: vi.fn(async () => {
    throw new Error("Bu kuponun kullanım hakkınız doldu");
  }),
  restoreCouponAfterReversal: vi.fn(async () => null),
}));
vi.mock("../orderShipmentService.js", () => ({
  ensureShipmentCreated: vi.fn(async () => {
    storedOrder.shipment = { status: "created" };
    return { ok: true, created: true };
  }),
  markShipmentManual: vi.fn(async () => ({ ok: true })),
  sendOnce: vi.fn(async () => true),
}));
vi.mock("../mail/orderStatus.js", () => ({
  sendOrderCancelledEmail: vi.fn(async () => ({ ok: true })),
}));
vi.mock("../emailService.js", () => ({
  sendOrderShippedEmail: vi.fn(async () => ({ ok: true })),
}));
vi.mock("../printJobService.js", async (importOriginal) => ({
  ...(await importOriginal()),
  findLatestPrintJobForOrder: vi.fn(async () => null),
  syncPrintJobsForOrder: vi.fn(async () => null),
}));
vi.mock("../adminNotificationService.js", () => ({
  maybeCreateLowStockNotification: vi.fn(async () => null),
}));
vi.mock("../storefrontCache.js", () => ({
  expireCatalogAfterStockChange: vi.fn(),
}));

const StockItem = (await import("../../models/StockItem.js")).default;
const { consumeCouponAfterSuccess } = await import("../../utils/couponEngine.js");
const { changeOrderStatus } = await import("./orderStatusService.js");

function makeOrder(overrides = {}) {
  return {
    _id: ORDER_ID,
    orderNumber: "AYY-2",
    status: "paid",
    items: [
      {
        kind: "product",
        ref: PRODUCT_ID,
        name: "Kılıf",
        qty: 2,
        unitPrice: 100,
        variant: { color: "Siyah", size: null, attribute: null },
      },
    ],
    address: {},
    payment: { status: "success", paidAt: new Date() },
    accounting: {
      stockApplied: true,
      couponConsumed: false,
      stockUsage: [
        { productId: String(PRODUCT_ID), color: "Siyah", size: null, attribute: null, qty: 2 },
      ],
    },
    tracking: {},
    save: vi.fn(async function save() {
      storedOrder = this;
    }),
    $session: vi.fn(),
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  StockItem.reset();
  StockItem.insert({
    ownerModel: "Product",
    owner: PRODUCT_ID,
    comboKey: "p|siyah||",
    color: "Siyah",
    size: null,
    attributeValue: null,
    qtyOnHand: 3,
    isActive: true,
  });
  storedOrder = makeOrder();
});

describe("changeOrderStatus accounting", () => {
  it("puts cancelled stock back on the ordered variant row", async () => {
    await changeOrderStatus(ORDER_ID, { status: "cancelled", fromStatus: "paid" });
    const rows = StockItem.all();
    expect(rows).toHaveLength(1);
    expect(rows[0].comboKey).toBe("p|siyah||");
    expect(rows[0].qtyOnHand).toBe(5);
    expect(storedOrder.accounting.stockApplied).toBe(false);
  });

  it("does not deduct stock again when a paid order with a shortfall is shipped", async () => {
    storedOrder = makeOrder({
      accounting: { stockApplied: false, couponConsumed: false, stockUsage: [] },
    });
    const result = await changeOrderStatus(ORDER_ID, { status: "shipped", fromStatus: "paid" });
    expect(result.shipmentError).toBeUndefined();
    expect(storedOrder.status).toBe("shipped");
    expect(StockItem.all()[0].qtyOnHand).toBe(3);
  });

  it("does not consume a coupon finalize could not use when a paid order is shipped", async () => {
    storedOrder = makeOrder({
      coupon: { couponId: "64b0000000000000000000c1", code: "TEK" },
      accounting: {
        stockApplied: true,
        couponConsumed: false,
        stockUsage: [
          { productId: String(PRODUCT_ID), color: "Siyah", size: null, attribute: null, qty: 2 },
        ],
      },
    });
    await changeOrderStatus(ORDER_ID, { status: "shipped", fromStatus: "paid" });
    expect(consumeCouponAfterSuccess).not.toHaveBeenCalled();
    expect(storedOrder.status).toBe("shipped");
  });

  it("still applies stock when a pending order becomes paid", async () => {
    storedOrder = makeOrder({
      status: "pending",
      payment: { status: "pending" },
      accounting: { stockApplied: false, couponConsumed: false, stockUsage: [] },
    });
    await changeOrderStatus(ORDER_ID, { status: "paid", fromStatus: "pending" });
    expect(StockItem.all()[0].qtyOnHand).toBe(1);
    expect(storedOrder.accounting.stockApplied).toBe(true);
    expect(storedOrder.accounting.stockUsage[0]).toMatchObject({ color: "Siyah", qty: 2 });
  });
});
