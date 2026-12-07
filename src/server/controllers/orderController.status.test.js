import { beforeEach, describe, expect, it, vi } from "vitest";

const ORDER_ID = "64b000000000000000000001";
let storedOrder = null;

function makeOrder(overrides = {}) {
  return {
    _id: ORDER_ID,
    orderNumber: "AYY-1",
    status: "paid",
    items: [],
    address: {},
    payment: { status: "pending" },
    accounting: { stockApplied: false, couponConsumed: false, stockUsage: [] },
    tracking: {},
    save: vi.fn(async function save() {
      storedOrder = this;
    }),
    $session: vi.fn(),
    ...overrides,
  };
}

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

vi.mock("../models/Order.js", () => ({
  default: {
    findById: vi.fn(() => query(() => storedOrder)),
    findOne: vi.fn(() => query(() => storedOrder)),
    updateOne: vi.fn(async () => ({ modifiedCount: 1 })),
  },
}));

const runInMongoTransaction = vi.fn(async (work) => work(null, { atomic: false }));
vi.mock("../db/transaction.js", () => ({ runInMongoTransaction }));

const ensureShipmentCreated = vi.fn();
const markShipmentManual = vi.fn(async () => {
  storedOrder.shipment = { status: "created", manual: true };
  return { ok: true };
});
const sendOnce = vi.fn(async () => true);
vi.mock("../services/orderShipmentService.js", () => ({
  ensureShipmentCreated,
  markShipmentManual,
  sendOnce,
}));

vi.mock("../services/mail/orderStatus.js", async (importOriginal) => ({
  ...(await importOriginal()),
  sendOrderCancelledEmail: vi.fn(async () => ({ ok: true })),
}));

vi.mock("../services/printJobService.js", async (importOriginal) => ({
  ...(await importOriginal()),
  findLatestPrintJobForOrder: vi.fn(async () => null),
  syncPrintJobsForOrder: vi.fn(async () => null),
}));

const { updateOrderStatus } = await import("./orderController.js");

function makeRes() {
  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      res.statusCode = code;
      return res;
    },
    json(body) {
      res.body = body;
      return res;
    },
  };
  return res;
}

function call(body) {
  const res = makeRes();
  return updateOrderStatus({ params: { id: ORDER_ID }, body }, res).then(() => res);
}

beforeEach(() => {
  vi.clearAllMocks();
  storedOrder = makeOrder();
});

describe("updateOrderStatus", () => {
  it("rejects a transition that is not allowed", async () => {
    storedOrder = makeOrder({ status: "shipped" });
    const res = await call({ status: "paid" });
    expect(res.statusCode).toBe(409);
    expect(res.body.code).toBe("INVALID_TRANSITION");
    expect(runInMongoTransaction).not.toHaveBeenCalled();
  });

  it("rejects setting the same status twice", async () => {
    storedOrder = makeOrder({ status: "cancelled" });
    const res = await call({ status: "cancelled", fromStatus: "cancelled" });
    expect(res.statusCode).toBe(409);
    expect(res.body.message).toBe("Sipariş zaten bu durumda");
    expect(sendOnce).not.toHaveBeenCalled();
  });

  it("rejects a change based on a stale status", async () => {
    const res = await call({ status: "cancelled", fromStatus: "pending" });
    expect(res.statusCode).toBe(409);
    expect(res.body.code).toBe("STATUS_CHANGED");
  });

  it("keeps the order out of shipped and sends no mail when MNG fails", async () => {
    ensureShipmentCreated.mockResolvedValue({ ok: false, status: 502, error: "İlçe yok" });
    const res = await call({ status: "shipped", fromStatus: "paid" });
    expect(res.statusCode).toBe(422);
    expect(res.body.code).toBe("SHIPMENT_FAILED");
    expect(res.body.message).toContain("İlçe yok");
    expect(res.body.order.orderNumber).toBe("AYY-1");
    expect(storedOrder.status).toBe("paid");
    expect(runInMongoTransaction).not.toHaveBeenCalled();
    expect(sendOnce).not.toHaveBeenCalled();
  });

  it("ships after the MNG record exists and sends the shipped mail once", async () => {
    ensureShipmentCreated.mockImplementation(async () => {
      storedOrder.shipment = { status: "created" };
      return { ok: true, created: true };
    });
    const res = await call({ status: "shipped", fromStatus: "paid" });
    expect(res.statusCode).toBe(200);
    expect(storedOrder.status).toBe("shipped");
    expect(sendOnce).toHaveBeenCalledTimes(1);
    expect(sendOnce.mock.calls[0][1]).toBe("shippedAt");
    expect(res.body.order.shipment).toMatchObject({ status: "created" });
  });

  it("can mark shipped without an MNG record when the admin chooses so", async () => {
    const res = await call({ status: "shipped", fromStatus: "paid", shipmentMode: "manual" });
    expect(res.statusCode).toBe(200);
    expect(ensureShipmentCreated).not.toHaveBeenCalled();
    expect(markShipmentManual).toHaveBeenCalled();
    expect(storedOrder.status).toBe("shipped");
  });

  it("cancels and sends the cancellation mail", async () => {
    const res = await call({ status: "cancelled", fromStatus: "paid" });
    expect(res.statusCode).toBe(200);
    expect(storedOrder.status).toBe("cancelled");
    expect(sendOnce).toHaveBeenCalledTimes(1);
    expect(sendOnce.mock.calls[0][1]).toBe("cancelledAt");
  });
});
