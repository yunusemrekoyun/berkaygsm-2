import { beforeEach, describe, expect, it, vi } from "vitest";
import { MngConfigError } from "./mngKargoService.js";
import {
  applyShipmentRecord,
  ensureShipmentCreated,
  sendOnce,
  syncShippedOrders,
} from "./orderShipmentService.js";

function fakeOrderModel({ claimResult = null, current = null } = {}) {
  return {
    findOneAndUpdate: vi.fn(async () => claimResult),
    findById: vi.fn(() => {
      const chain = { select: () => chain, lean: async () => current };
      return chain;
    }),
    updateOne: vi.fn(async () => ({ modifiedCount: 1 })),
  };
}

describe("ensureShipmentCreated", () => {
  const order = { _id: "64b000000000000000000001", orderNumber: "AYY-1", status: "paid" };
  let deps;

  beforeEach(() => {
    deps = {
      createShipment: vi.fn(),
      notifyAlert: vi.fn(async () => true),
      createShipmentFailedNotification: vi.fn(async () => null),
    };
  });

  it("reuses an existing shipment without calling MNG", async () => {
    const Order = fakeOrderModel();
    const result = await ensureShipmentCreated(
      { ...order, shipment: { status: "created" } },
      { deps: { ...deps, Order } }
    );
    expect(result).toEqual({ ok: true, created: false });
    expect(Order.findOneAndUpdate).not.toHaveBeenCalled();
    expect(deps.createShipment).not.toHaveBeenCalled();
  });

  it("records a created shipment on the order", async () => {
    const Order = fakeOrderModel({ claimResult: { ...order, shipment: { status: "pending" } } });
    deps.createShipment.mockResolvedValue({ shipmentId: "175", referenceId: "AYY-1" });

    const result = await ensureShipmentCreated(order, { deps: { ...deps, Order } });

    expect(result).toEqual({ ok: true, created: true });
    const [filter, update] = Order.findOneAndUpdate.mock.calls[0];
    expect(filter.$or[0]).toEqual({ "shipment.status": { $nin: ["pending", "created"] } });
    expect(update.$inc).toEqual({ "shipment.attempts": 1 });
    const set = Order.updateOne.mock.calls[0][1].$set;
    expect(set).toMatchObject({
      "shipment.status": "created",
      "shipment.shipmentId": "175",
      "tracking.referenceId": "AYY-1",
      "tracking.statusCode": 1,
      "tracking.lastSyncedAt": null,
    });
    expect(deps.notifyAlert).not.toHaveBeenCalled();
  });

  it("marks the failure, alerts the owner and adds an admin notification", async () => {
    const Order = fakeOrderModel({ claimResult: { ...order } });
    deps.createShipment.mockRejectedValue(new Error("MNG kargo oluşturulamadı (400): İlçe yok"));

    const result = await ensureShipmentCreated(order, { deps: { ...deps, Order } });

    expect(result).toMatchObject({ ok: false, status: 502 });
    expect(result.error).toContain("İlçe yok");
    expect(Order.updateOne.mock.calls[0][1].$set).toMatchObject({
      "shipment.status": "failed",
      "shipment.lastError": "MNG kargo oluşturulamadı (400): İlçe yok",
    });
    expect(deps.notifyAlert).toHaveBeenCalledWith(
      expect.objectContaining({ title: "MNG kargo kaydı oluşturulamadı" })
    );
    expect(deps.createShipmentFailedNotification).toHaveBeenCalledWith({
      orderId: order._id,
      orderNumber: "AYY-1",
      error: "MNG kargo oluşturulamadı (400): İlçe yok",
    });
  });

  it("does not start a second create while one is in flight", async () => {
    const Order = fakeOrderModel({ claimResult: null, current: { shipment: { status: "pending" } } });
    const result = await ensureShipmentCreated(order, { deps: { ...deps, Order } });
    expect(result).toMatchObject({ ok: false, status: 409 });
    expect(deps.createShipment).not.toHaveBeenCalled();
  });
});

describe("applyShipmentRecord", () => {
  it("stores the tracking number once and completes a delivered order", () => {
    const order = { status: "shipped", tracking: { referenceId: "AYY-1", statusCode: 1 } };
    const now = new Date("2026-12-08T10:00:00Z");
    const change = applyShipmentRecord(
      order,
      { referenceId: "AYY-1", barcode: "MNG1", statusCode: 5, isDelivered: false },
      { now, env: {} }
    );
    expect(change).toMatchObject({
      barcodeArrived: true,
      delivered: true,
      completedNow: true,
      statusChanged: true,
    });
    expect(order.status).toBe("completed");
    expect(order.tracking).toMatchObject({
      barcode: "MNG1",
      statusLabel: "Teslim Edildi",
      deliveredAt: now,
      lastSyncedAt: now,
    });

    const again = applyShipmentRecord(
      order,
      { referenceId: "AYY-1", barcode: "MNG1", statusCode: 5 },
      { now, env: {} }
    );
    expect(again).toMatchObject({ barcodeArrived: false, completedNow: false, statusChanged: false });
  });

  it("keeps an in-transit order shipped", () => {
    const order = { status: "shipped", tracking: {} };
    const change = applyShipmentRecord(order, { statusCode: "2" }, { env: {} });
    expect(change.delivered).toBe(false);
    expect(order.status).toBe("shipped");
    expect(order.tracking.statusLabel).toBe("Transfer Aşamasında");
  });
});

describe("sendOnce", () => {
  it("sends only when the flag could be claimed and releases it on failure", async () => {
    const OrderModel = { updateOne: vi.fn(async () => ({ modifiedCount: 1 })) };
    const send = vi.fn(async () => ({ ok: false, error: "smtp" }));
    await expect(sendOnce({ _id: "1" }, "trackingAt", send, { OrderModel })).resolves.toBe(false);
    expect(OrderModel.updateOne).toHaveBeenLastCalledWith(
      { _id: "1" },
      { $set: { "customerNotifications.trackingAt": null } }
    );

    OrderModel.updateOne.mockResolvedValueOnce({ modifiedCount: 0 });
    const send2 = vi.fn();
    await expect(sendOnce({ _id: "1" }, "trackingAt", send2, { OrderModel })).resolves.toBe(false);
    expect(send2).not.toHaveBeenCalled();
  });
});

describe("syncShippedOrders", () => {
  function makeOrder(overrides = {}) {
    return {
      _id: overrides._id || "64b000000000000000000001",
      orderNumber: "AYY-1",
      status: "shipped",
      tracking: { referenceId: "AYY-1" },
      shipment: { status: "created" },
      user: null,
      save: vi.fn(async () => {}),
      markModified: vi.fn(),
      ...overrides,
    };
  }

  function makeDeps(orders, fetchImpl) {
    const findCalls = [];
    const Order = {
      find: vi.fn((filter) => {
        const call = { filter };
        findCalls.push(call);
        const chain = {
          sort: (value) => ((call.sort = value), chain),
          limit: (value) => ((call.limit = value), chain),
          populate: async () => orders,
        };
        return chain;
      }),
      updateOne: vi.fn(async () => ({ modifiedCount: 1 })),
    };
    return {
      findCalls,
      deps: {
        Order,
        fetchShipmentStatus: vi.fn(fetchImpl),
        notifyAlert: vi.fn(async () => true),
        sendTrackingNumberEmail: vi.fn(async () => ({ ok: true })),
        sendOrderDeliveredEmail: vi.fn(async () => ({ ok: true })),
        sendOrderShippedSms: vi.fn(async () => ({ ok: true })),
        buildReviewLinks: vi.fn(async () => [{ name: "Kılıf", url: "https://x/product/kilif" }]),
      },
    };
  }

  it("looks at every shipped, undelivered order, oldest check first, in a bounded batch", async () => {
    const { deps, findCalls } = makeDeps([], async () => null);
    const summary = await syncShippedOrders({ env: {}, batchSize: 10, deps });
    expect(findCalls[0]).toEqual({
      filter: { status: "shipped", "tracking.deliveredAt": null },
      sort: { "tracking.lastSyncedAt": 1, createdAt: 1 },
      limit: 10,
    });
    expect(summary.checked).toBe(0);
  });

  it("mails the tracking number and the delivery once, and completes the order", async () => {
    const order = makeOrder();
    const { deps } = makeDeps([order], async () => ({
      referenceId: "AYY-1",
      shipment: { shipmentNumber: "MNG1", shipmentStatusCode: 5 },
    }));

    const summary = await syncShippedOrders({ env: {}, deps });

    expect(summary).toMatchObject({ checked: 1, updated: 1, trackingNumbers: 1, completed: 1 });
    expect(order.status).toBe("completed");
    expect(order.save).toHaveBeenCalled();
    expect(deps.sendTrackingNumberEmail).toHaveBeenCalledWith(
      expect.objectContaining({ barcode: "MNG1" })
    );
    expect(deps.sendOrderShippedSms).toHaveBeenCalledTimes(1);
    expect(deps.sendOrderDeliveredEmail).toHaveBeenCalledWith(
      expect.objectContaining({ reviewLinks: [{ name: "Kılıf", url: "https://x/product/kilif" }] })
    );
  });

  it("never mails customers of old orders without a shipment record", async () => {
    const order = makeOrder({ shipment: undefined });
    const { deps } = makeDeps([order], async () => ({
      referenceId: "AYY-1",
      shipment: { shipmentNumber: "MNG1", shipmentStatusCode: 5 },
    }));
    await syncShippedOrders({ env: {}, deps });
    expect(order.status).toBe("completed");
    expect(deps.sendTrackingNumberEmail).not.toHaveBeenCalled();
    expect(deps.sendOrderDeliveredEmail).not.toHaveBeenCalled();
    expect(deps.sendOrderShippedSms).not.toHaveBeenCalled();
  });

  it("touches unknown shipments so the next run moves on", async () => {
    const order = makeOrder();
    const { deps } = makeDeps([order], async () => null);
    const summary = await syncShippedOrders({ env: {}, deps });
    expect(summary.notFound).toBe(1);
    expect(deps.Order.updateOne).toHaveBeenCalledWith(
      { _id: order._id },
      { $set: { "tracking.lastSyncedAt": expect.any(Date) } }
    );
  });

  it("stops and alerts on a configuration error", async () => {
    const { deps } = makeDeps([makeOrder(), makeOrder({ _id: "2" })], async () => {
      throw new MngConfigError("MNG_API_BASE_URL tanımlı değil");
    });
    const summary = await syncShippedOrders({ env: {}, deps });
    expect(summary).toMatchObject({ checked: 1, errors: 1, aborted: "config" });
    expect(deps.fetchShipmentStatus).toHaveBeenCalledTimes(1);
    expect(deps.notifyAlert).toHaveBeenCalledWith(
      expect.objectContaining({ dedupeKey: "mng-sync:failed" })
    );
  });

  it("respects the time budget", async () => {
    let t = 0;
    const { deps } = makeDeps([makeOrder(), makeOrder({ _id: "2" })], async () => {
      t += 5000;
      return null;
    });
    const summary = await syncShippedOrders({
      env: {},
      deps,
      timeBudgetMs: 1000,
      clock: () => t,
    });
    expect(summary).toMatchObject({ checked: 1, remaining: 1, aborted: "time_budget" });
  });
});
