import { beforeEach, describe, expect, it, vi } from "vitest";

const state = { session: null, updated: null };

vi.mock("../models/PaynetSession.js", () => ({
  default: {
    findOne: vi.fn(async () => state.session),
    // Mimics MongoDB: the update only applies when the filter matches.
    findOneAndUpdate: vi.fn(async (filter, update) => {
      const s = state.session;
      if (!s || !filter.status.$in.includes(s.status)) return null;
      state.updated = { ...s, ...update.$set };
      return state.updated;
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
}));
vi.mock("../db/transaction.js", () => ({
  runInMongoTransaction: vi.fn(async (work) => work(null, { atomic: false })),
}));
vi.mock("../services/emailService.js", () => ({
  sendOrderAdminEmail: vi.fn(),
  sendOrderCustomerEmail: vi.fn(),
  sendPaymentManualReviewAdminEmail: vi.fn(),
}));
vi.mock("../services/smsService.js", () => ({ sendOrderReceivedSms: vi.fn() }));
vi.mock("../services/alertService.js", () => ({ notifyAlert: vi.fn() }));
const releasePaynetSessionReservation = vi.fn();
vi.mock("../services/paynetSessionLifecycle.js", () => ({
  expireDuePaynetSessions: vi.fn(),
  releasePaynetSessionReservation,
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

const { handlePaynetReturn } = await import("./paynetController.js");

function makeRes() {
  const res = {
    statusCode: 200,
    headers: {},
    status(code) {
      res.statusCode = code;
      return res;
    },
    setHeader(key, value) {
      res.headers[key] = value;
      return res;
    },
    send() {
      return res;
    },
  };
  return res;
}

function sessionWith(status) {
  return {
    _id: "64b000000000000000000009",
    referanceNo: "pn_test",
    status,
    stockReservation: { state: "reserved", entries: [{ id: "x", qty: 1 }] },
  };
}

beforeEach(() => {
  state.session = null;
  state.updated = null;
  releasePaynetSessionReservation.mockClear();
});

describe("handlePaynetReturn failure path", () => {
  it.each(["manual_review", "success"])(
    "never flips a %s session to failed or releases its stock",
    async (status) => {
      state.session = sessionWith(status);
      const res = makeRes();
      await handlePaynetReturn(
        { method: "GET", query: { reference_no: "pn_test", status: "failed" }, body: {} },
        res,
      );
      expect(res.statusCode).toBe(303);
      expect(state.updated).toBeNull();
      expect(releasePaynetSessionReservation).not.toHaveBeenCalled();
    },
  );

  it("fails a pending session and releases its reservation once", async () => {
    state.session = sessionWith("pending");
    const res = makeRes();
    await handlePaynetReturn(
      { method: "GET", query: { reference_no: "pn_test", status: "failed" }, body: {} },
      res,
    );
    expect(state.updated?.status).toBe("failed");
    expect(releasePaynetSessionReservation).toHaveBeenCalledTimes(1);
  });
});
