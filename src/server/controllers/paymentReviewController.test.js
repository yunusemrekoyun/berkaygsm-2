import { beforeEach, describe, expect, it, vi } from "vitest";

const findCalls = [];
const rows = [
  {
    _id: "64b000000000000000000001",
    referanceNo: "REF1",
    status: "manual_review",
    pricing: { total: 1499.9, currency: "TRY" },
    verification: { paidAmount: 1400 },
    customer: { fullName: "Ali Veli", email: "ali@example.com", phone: "+905321234567" },
    items: [{ kind: "product" }],
    lastError: { code: "AMOUNT_MISMATCH" },
    manualReviewNotification: { state: "sent" },
    createdAt: new Date("2026-12-01T10:00:00Z"),
    updatedAt: new Date("2026-12-01T10:05:00Z"),
  },
  {
    _id: "64b000000000000000000002",
    referanceNo: "pn_orphan",
    status: "manual_review",
    orphan: true,
    pricing: { total: 250 },
    items: [],
    lastError: { code: "ORPHAN_PAYMENT" },
  },
];

const findById = vi.fn();
const sendPaymentResolvedCustomerEmail = vi.fn(async () => ({ ok: true }));
vi.mock("../services/mail/paymentReview.js", () => ({ sendPaymentResolvedCustomerEmail }));
vi.mock("../models/PaynetSession.js", () => ({
  default: {
    findById: (...args) => {
      const chain = { select: () => chain, lean: async () => findById(...args) };
      return chain;
    },
    find: vi.fn((filter) => {
      const call = { filter };
      findCalls.push(call);
      const chain = {
        sort: (value) => ((call.sort = value), chain),
        limit: (value) => ((call.limit = value), chain),
        select: (value) => ((call.select = value), chain),
        lean: async () => (filter.status === "manual_review" ? rows : []),
      };
      return chain;
    }),
  },
}));
const orderUpdate = vi.fn();
vi.mock("../models/Order.js", () => ({
  default: {
    find: vi.fn(() => {
      const chain = {
        sort: () => chain,
        limit: () => chain,
        select: () => chain,
        lean: async () => [],
      };
      return chain;
    }),
    findOneAndUpdate: (...args) => {
      orderUpdate(...args);
      const chain = { select: () => chain, lean: async () => ({ orderNumber: "AYY-1" }) };
      return chain;
    },
  },
}));
const resolvePaynetReviewSession = vi.fn();
vi.mock("../services/paynetSessionLifecycle.js", () => ({ resolvePaynetReviewSession }));
const convertReviewSessionToOrder = vi.fn();
vi.mock("../services/paynetPaymentProcessor.js", () => ({
  RECHECK_MIN_AGE_MS: 120000,
  convertReviewSessionToOrder,
}));

const {
  listPaynetReviewSessions,
  convertPaynetReviewSession,
  resolvePaynetReviewSessionHandler,
  resolveFlaggedOrder,
} = await import("./paymentReviewController.js");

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

beforeEach(() => {
  findCalls.length = 0;
  vi.clearAllMocks();
});

describe("listPaynetReviewSessions", () => {
  it("lists parked payments with amount, customer, reason and time", async () => {
    const res = makeRes();
    await listPaynetReviewSessions({}, res);

    expect(findCalls[0].filter).toEqual({ status: "manual_review" });
    expect(findCalls[0].limit).toBe(100);
    expect(findCalls[0].select).not.toMatch(/callbackData|paymentUrl|identityNumber/);
    expect(res.body.sessions[0]).toMatchObject({
      id: "64b000000000000000000001",
      total: 1499.9,
      paidAmount: 1400,
      reasonCode: "AMOUNT_MISMATCH",
      canConvert: true,
      customer: { fullName: "Ali Veli", email: "ali@example.com" },
    });
    expect(res.body.sessions[1]).toMatchObject({ orphan: true, canConvert: false });
  });
});

describe("review actions", () => {
  it("requires a note to mark a session resolved", async () => {
    const res = makeRes();
    await resolvePaynetReviewSessionHandler(
      { params: { id: "64b000000000000000000001" }, body: { note: " " } },
      res
    );
    expect(res.statusCode).toBe(400);
    expect(resolvePaynetReviewSession).not.toHaveBeenCalled();
  });

  it("passes the admin and note when resolving", async () => {
    const resolved = { referanceNo: "REF1", customer: { email: "ali@example.com" } };
    resolvePaynetReviewSession.mockResolvedValue(resolved);
    const res = makeRes();
    await resolvePaynetReviewSessionHandler(
      { params: { id: "64b000000000000000000001" }, body: { note: "İade edildi" }, userId: "u1" },
      res
    );
    expect(res.body).toEqual({ ok: true, customerNotified: true });
    expect(resolvePaynetReviewSession).toHaveBeenCalledWith("64b000000000000000000001", {
      note: "İade edildi",
      adminId: "u1",
    });
    expect(sendPaymentResolvedCustomerEmail).toHaveBeenCalledWith({ session: resolved });
  });

  it("still succeeds when the customer e-mail fails after resolving", async () => {
    resolvePaynetReviewSession.mockResolvedValue({ referanceNo: "REF1" });
    sendPaymentResolvedCustomerEmail.mockRejectedValueOnce(new Error("smtp down"));
    const res = makeRes();
    await resolvePaynetReviewSessionHandler(
      { params: { id: "64b000000000000000000001" }, body: { note: "İade edildi" } },
      res
    );
    expect(res.body).toEqual({ ok: true, customerNotified: false });
  });

  it("says the session is busy when it is still under review but locked", async () => {
    resolvePaynetReviewSession.mockResolvedValue(null);
    findById.mockResolvedValue({ status: "manual_review", order: null });
    const res = makeRes();
    await resolvePaynetReviewSessionHandler(
      { params: { id: "64b000000000000000000001" }, body: { note: "İade edildi" } },
      res
    );
    expect(res.statusCode).toBe(409);
    expect(res.body.message).toBe("Bu kayıt şu anda işleniyor, birazdan tekrar deneyin.");
  });

  it("passes an explicit force flag and reports when confirmation is needed", async () => {
    convertReviewSessionToOrder.mockResolvedValue({
      ok: false,
      status: 409,
      code: "CONFIRMATION_REQUIRED",
      needsConfirmation: true,
      message: "Paynet'e şu anda ulaşılamıyor.",
    });
    const res = makeRes();
    await convertPaynetReviewSession({ params: { id: "64b000000000000000000001" }, body: { force: "yes" } }, res);
    expect(convertReviewSessionToOrder.mock.calls[0][1].force).toBe(false);
    expect(res.statusCode).toBe(409);
    expect(res.body).toMatchObject({ code: "CONFIRMATION_REQUIRED", needsConfirmation: true });

    await convertPaynetReviewSession({ params: { id: "64b000000000000000000001" }, body: { force: true } }, makeRes());
    expect(convertReviewSessionToOrder.mock.calls[1][1].force).toBe(true);
  });

  it("returns the processor's Turkish error when conversion is not possible", async () => {
    convertReviewSessionToOrder.mockResolvedValue({
      ok: false,
      status: 400,
      message: "Bu kayıtta sepet bilgisi yok; siparişe çevrilemez.",
    });
    const res = makeRes();
    await convertPaynetReviewSession({ params: { id: "64b000000000000000000002" }, body: {} }, res);
    expect(res.statusCode).toBe(400);
    expect(res.body.message).toMatch(/siparişe çevrilemez/);
  });

  it("rejects an invalid id", async () => {
    const res = makeRes();
    await convertPaynetReviewSession({ params: { id: "nope" }, body: {} }, res);
    expect(res.statusCode).toBe(400);
    expect(convertReviewSessionToOrder).not.toHaveBeenCalled();
  });

  it("closes an order flag only while it is open", async () => {
    const res = makeRes();
    await resolveFlaggedOrder(
      { params: { id: "64b0000000000000000000aa" }, body: { note: "Tedarik edildi" } },
      res
    );
    expect(res.body).toEqual({ ok: true });
    const [filter, update] = orderUpdate.mock.calls[0];
    expect(filter).toMatchObject({ "flags.resolvedAt": null });
    expect(update.$set["flags.resolvedNote"]).toBe("Tedarik edildi");
  });
});
