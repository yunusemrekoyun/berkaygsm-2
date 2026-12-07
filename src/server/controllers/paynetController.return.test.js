import { beforeEach, describe, expect, it, vi } from "vitest";

const state = { session: null };
const findOneAndUpdate = vi.fn();

vi.mock("../models/PaynetSession.js", () => ({
  default: {
    findOne: vi.fn(() => {
      const chain = {
        select: () => chain,
        lean: async () => state.session,
        then: (resolve, reject) => Promise.resolve(state.session).then(resolve, reject),
      };
      return chain;
    }),
    findOneAndUpdate,
  },
}));
vi.mock("../models/User.js", () => ({ default: {} }));
vi.mock("../models/Order.js", () => ({ default: {} }));
vi.mock("./orderController.js", () => ({
  buildOrderPreparation: vi.fn(),
  normalizeCode: (v) => v,
  releaseReservedStock: vi.fn(),
  reservePreparedStock: vi.fn(),
  roundCurrency: (v) => v,
}));
vi.mock("../db/transaction.js", () => ({
  runInMongoTransaction: vi.fn(async (work) => work(null, { atomic: false })),
}));
const releasePaynetSessionReservation = vi.fn();
vi.mock("../services/paynetSessionLifecycle.js", () => ({
  expireDuePaynetSessions: vi.fn(),
  releasePaynetSessionReservation,
}));
vi.mock("../services/paynetOrderFinalizer.js", () => ({ buildOrderSnapshot: vi.fn() }));
const processPaynetNotification = vi.fn();
vi.mock("../services/paynetPaymentProcessor.js", () => ({
  RESULT_CODES: {
    ORDER_CREATED: "ORDER_CREATED",
    ALREADY_DONE: "ALREADY_DONE",
    MANUAL_REVIEW: "MANUAL_REVIEW",
    PENDING: "PENDING_VERIFICATION",
    NOT_SUCCEEDED: "PAYMENT_NOT_SUCCEEDED",
    SESSION_NOT_FOUND: "SESSION_NOT_FOUND",
    RESOLVED: "RESOLVED",
  },
  processPaynetNotification,
}));
vi.mock("../config/paynet.js", () => ({
  assertPaynetConfigured: () => ({ publicBaseUrl: "https://shop.test" }),
  getPaynetCallbackUrl: vi.fn(),
  getPaynetReturnUrl: vi.fn(),
}));
vi.mock("../services/paynetService.js", () => ({
  checkPaynetTransaction: vi.fn(),
  createPaynetMailOrder: vi.fn(),
}));

const { handlePaynetReturn, buildResultRedirectUrl, parseLegalConsent } = await import(
  "./paynetController.js"
);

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

function sessionWith(status, extra = {}) {
  return {
    _id: "64b000000000000000000009",
    referanceNo: "pn_test",
    status,
    order: null,
    customer: { email: "musteri@example.com" },
    stockReservation: { state: "reserved", entries: [{ id: "x", qty: 1 }] },
    ...extra,
  };
}

async function returnWith(query) {
  const res = makeRes();
  await handlePaynetReturn({ method: "GET", query, body: {}, headers: {} }, res);
  return res;
}

beforeEach(() => {
  state.session = null;
  vi.clearAllMocks();
});

describe("handlePaynetReturn", () => {
  it.each(["pending", "callback_received", "manual_review", "expired"])(
    "never changes a %s session or releases its stock on a failure signal",
    async (status) => {
      state.session = sessionWith(status);
      const res = await returnWith({ reference_no: "pn_test", status: "failed" });
      expect(res.statusCode).toBe(303);
      expect(findOneAndUpdate).not.toHaveBeenCalled();
      expect(releasePaynetSessionReservation).not.toHaveBeenCalled();
      expect(processPaynetNotification).not.toHaveBeenCalled();
    }
  );

  it("sends a paid session to the result page by reference, without e-mail", async () => {
    state.session = sessionWith("success", { order: "64b0000000000000000000aa" });
    const res = await returnWith({ reference_no: "pn_test", status: "failed" });
    expect(res.headers.Location).toBe("https://shop.test/checkout/success?status=paid&ref=pn_test");
    expect(res.headers.Location).not.toContain("musteri");
  });

  it("shows the review state for a parked session instead of a failure", async () => {
    state.session = sessionWith("manual_review");
    const res = await returnWith({ reference_no: "pn_test", status: "failed" });
    expect(res.headers.Location).toBe("https://shop.test/checkout/success?status=review&ref=pn_test");
  });

  it("uses fixed reason codes instead of provider text", async () => {
    state.session = sessionWith("pending");
    const cancelled = await returnWith({ reference_no: "pn_test" });
    expect(cancelled.headers.Location).toBe(
      "https://shop.test/checkout/success?status=failed&ref=pn_test&reason=cancelled"
    );
    const missing = await returnWith({});
    expect(missing.headers.Location).toBe(
      "https://shop.test/checkout/success?status=failed&reason=missing_ref"
    );
  });
});

describe("buildResultRedirectUrl", () => {
  it("only carries status, opaque reference and reason", () => {
    const url = new URL(buildResultRedirectUrl("https://shop.test/", { status: "pending", ref: "pn_1" }));
    expect([...url.searchParams.keys()]).toEqual(["status", "ref"]);
  });
});

describe("parseLegalConsent", () => {
  it.each([
    [undefined, null],
    [{ accepted: "true", version: "v1" }, null],
    [{ accepted: true, version: "  " }, null],
    [{ accepted: true }, null],
    [{ accepted: true, version: " 2026-12 " }, { version: "2026-12" }],
  ])("%j -> %j", (input, expected) => {
    expect(parseLegalConsent(input)).toEqual(expected);
  });
});
