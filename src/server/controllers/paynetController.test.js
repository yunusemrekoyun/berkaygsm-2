import { describe, expect, it, vi } from "vitest";

const findCalls = [];
const rows = [
  {
    _id: "64b000000000000000000001",
    referanceNo: "REF1",
    status: "manual_review",
    mode: "live",
    pricing: { total: 1499.9, currency: "TRY" },
    customer: { fullName: "Ali Veli", email: "ali@example.com", phone: "+905321234567" },
    order: null,
    lastError: { phase: "callback", code: "AMOUNT_MISMATCH", message: "x" },
    manualReviewNotification: { state: "pending", attemptCount: 2 },
    stockReservation: { state: "reserved" },
    createdAt: new Date("2026-12-01T10:00:00Z"),
    updatedAt: new Date("2026-12-01T10:05:00Z"),
  },
];

vi.mock("../models/PaynetSession.js", () => ({
  default: {
    find: vi.fn((filter) => {
      const call = { filter };
      findCalls.push(call);
      const chain = {
        sort: (value) => ((call.sort = value), chain),
        limit: (value) => ((call.limit = value), chain),
        select: (value) => ((call.select = value), chain),
        lean: async () => rows,
      };
      return chain;
    }),
  },
}));
vi.mock("../models/User.js", () => ({ default: {} }));
vi.mock("./orderController.js", () => ({
  buildOrderPreparation: vi.fn(),
  finalizeOrder: vi.fn(),
  normalizeCode: (v) => v,
  releaseReservedStock: vi.fn(),
  reservePreparedStock: vi.fn(),
  roundCurrency: (v) => v,
  runInMongoTransaction: vi.fn(),
}));
vi.mock("../services/emailService.js", () => ({
  sendOrderAdminEmail: vi.fn(),
  sendOrderCustomerEmail: vi.fn(),
  sendPaymentManualReviewAdminEmail: vi.fn(),
}));
vi.mock("../services/smsService.js", () => ({ sendOrderReceivedSms: vi.fn() }));
vi.mock("../services/alertService.js", () => ({ notifyAlert: vi.fn() }));
vi.mock("../services/paynetSessionLifecycle.js", () => ({
  expireDuePaynetSessions: vi.fn(),
  releasePaynetSessionReservation: vi.fn(),
}));
vi.mock("../config/paynet.js", () => ({
  assertPaynetConfigured: vi.fn(),
  getPaynetCallbackUrl: vi.fn(),
  getPaynetReturnUrl: vi.fn(),
}));
vi.mock("../services/paynetService.js", () => ({
  checkPaynetTransaction: vi.fn(),
  createPaynetMailOrder: vi.fn(),
}));

const { listPaynetReviewSessions, PAYNET_REVIEW_STATUSES } = await import(
  "./paynetController.js"
);

describe("listPaynetReviewSessions", () => {
  it("lists the last 100 review-worthy sessions with minimal fields", async () => {
    const res = { json: vi.fn((body) => body) };
    const body = await listPaynetReviewSessions({}, res);

    expect(findCalls[0].filter).toEqual({
      status: { $in: ["manual_review", "callback_received", "failed"] },
    });
    expect(PAYNET_REVIEW_STATUSES).toEqual(["manual_review", "callback_received", "failed"]);
    expect(findCalls[0].limit).toBe(100);
    expect(findCalls[0].select).not.toMatch(/callbackData|paymentUrl|identityNumber/);

    expect(body.count).toBe(1);
    expect(body.sessions[0]).toMatchObject({
      id: "64b000000000000000000001",
      referanceNo: "REF1",
      status: "manual_review",
      total: 1499.9,
      notificationState: "pending",
      notificationAttempts: 2,
      stockReservationState: "reserved",
      orderId: null,
    });
  });
});
