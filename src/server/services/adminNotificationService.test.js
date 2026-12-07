import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const findOne = vi.fn();
const create = vi.fn();
const findOneAndUpdate = vi.fn();
vi.mock("../models/AdminNotification.js", () => ({
  default: {
    findOne: (...args) => ({ lean: async () => findOne(...args) }),
    create: (...args) => create(...args),
    findOneAndUpdate: (...args) => findOneAndUpdate(...args),
  },
}));
vi.mock("../models/Product.js", () => ({ default: {} }));

const {
  buildAdminNotification,
  createAdminNotification,
  getLowStockThreshold,
} = await import("./adminNotificationService.js");

const ORDER_ID = "64b000000000000000000011";
const SESSION_ID = "64b000000000000000000012";
const MESSAGE_ID = "64b000000000000000000013";

beforeEach(() => {
  findOne.mockReset();
  create.mockReset();
  findOneAndUpdate.mockReset();
  findOneAndUpdate.mockImplementation(async (filter, update) => ({ _id: "n2", ...filter, ...update.$set }));
  findOne.mockResolvedValue(null);
  create.mockImplementation(async (doc) => ({ _id: "n1", ...doc }));
});

afterEach(() => {
  delete process.env.LOW_STOCK_THRESHOLD;
});

describe("low stock threshold", () => {
  it("defaults to 3 and reads LOW_STOCK_THRESHOLD", () => {
    expect(getLowStockThreshold()).toBe(3);
    process.env.LOW_STOCK_THRESHOLD = "5";
    expect(getLowStockThreshold()).toBe(5);
    process.env.LOW_STOCK_THRESHOLD = "abc";
    expect(getLowStockThreshold()).toBe(3);
    process.env.LOW_STOCK_THRESHOLD = "-1";
    expect(getLowStockThreshold()).toBe(3);
  });
});

describe("operational notifications", () => {
  it("builds a new order notice", () => {
    const built = buildAdminNotification("new_order", {
      order: { _id: ORDER_ID, orderNumber: "AYY-1", total: 1250.5, customer: { fullName: "Ayşe" } },
    });
    expect(built).toMatchObject({
      type: "new_order",
      ownerModel: "Order",
      owner: ORDER_ID,
      dedupeKey: `order:${ORDER_ID}`,
      title: "Yeni sipariş",
      data: { orderNumber: "AYY-1", customerName: "Ayşe", amount: 1250.5 },
    });
    expect(built.message).toContain("AYY-1");
  });

  it("builds payment review, shipment and contact notices", () => {
    expect(
      buildAdminNotification("payment_review", {
        session: { _id: SESSION_ID, referanceNo: "REF1", lastError: { code: "AMOUNT_MISMATCH" } },
        paidAmount: 10,
      }).data
    ).toMatchObject({ referenceNo: "REF1", amount: 10, reason: "Ödenen tutar sipariş tutarından düşük" });

    const shipment = buildAdminNotification("shipment_failed", {
      order: { _id: ORDER_ID, orderNumber: "AYY-2" },
      error: new Error("MNG 500"),
    });
    expect(shipment.dedupeUnreadOnly).toBe(true);
    expect(shipment.data.reason).toBe("MNG 500");

    const contact = buildAdminNotification("contact_message", {
      message: { _id: MESSAGE_ID, name: "Can", email: "can@example.com", subject: "İade" },
    });
    expect(contact).toMatchObject({ ownerModel: "ContactMessage", message: "Can: İade" });
  });

  it("returns null for unknown types or missing ids", () => {
    expect(buildAdminNotification("nope", {})).toBeNull();
    expect(buildAdminNotification("new_order", { order: {} })).toBeNull();
  });

  it("stores the notice with its dedupe key", async () => {
    const created = await createAdminNotification("contact_message", {
      message: { _id: MESSAGE_ID, name: "Can", subject: "Soru" },
    });
    expect(findOne).toHaveBeenCalledWith({ type: "contact_message", comboKey: `contact:${MESSAGE_ID}` });
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0][0]).toMatchObject({ comboKey: `contact:${MESSAGE_ID}`, owner: MESSAGE_ID });
    expect(created.type).toBe("contact_message");
  });

  it("does not create a duplicate", async () => {
    findOne.mockResolvedValue({ _id: "existing" });
    const result = await createAdminNotification("payment_review", { session: { _id: SESSION_ID } });
    expect(result).toEqual({ _id: "existing" });
    expect(create).not.toHaveBeenCalled();
  });

  it("keeps one unread shipment failure per order and refreshes its text", async () => {
    await createAdminNotification("shipment_failed", {
      order: { _id: ORDER_ID, orderNumber: "AYY-9" },
      error: "İlçe yok",
    });
    expect(findOne).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    const [filter, update, options] = findOneAndUpdate.mock.calls[0];
    expect(filter).toEqual({
      type: "shipment_failed",
      comboKey: `shipment:${ORDER_ID}`,
      readAt: null,
    });
    expect(update.$set.message).toContain("İlçe yok");
    expect(update.$set.data).toMatchObject({ orderNumber: "AYY-9", reason: "İlçe yok" });
    expect(update.$setOnInsert).toEqual({ ownerModel: "Order", owner: ORDER_ID });
    expect(options).toMatchObject({ upsert: true, new: true });
  });

  it("never throws", async () => {
    create.mockRejectedValue(new Error("db down"));
    await expect(
      createAdminNotification("new_order", { order: { _id: ORDER_ID } })
    ).resolves.toBeNull();
    await expect(createAdminNotification("unknown", {})).resolves.toBeNull();
  });
});
