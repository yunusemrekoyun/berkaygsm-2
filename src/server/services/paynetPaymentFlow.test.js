/**
 * Money-path tests: initialize -> callback/return -> order, run through the
 * real controller, processor, finalizer, lifecycle and orderController code.
 * MongoDB is replaced by in-memory models (src/server/testing/memoryModel.js);
 * Paynet, mail and SMS are mocked.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import mongoose from "mongoose";

vi.mock("../models/PaynetSession.js", async (importOriginal) => {
  const { createMemoryModel } = await import("../testing/memoryModel.js");
  // Documents are cast through the real schema so they carry exactly the
  // defaults MongoDB would store (dotted writes under a null parent fail).
  const real = (await importOriginal()).default;
  return { default: createMemoryModel({ name: "PaynetSession", schemaModel: real }) };
});
vi.mock("../models/Order.js", async () => {
  const { createMemoryModel } = await import("../testing/memoryModel.js");
  return { default: createMemoryModel({ name: "Order", defaults: () => ({ flags: null }) }) };
});
vi.mock("../models/StockItem.js", async () => {
  const { createMemoryModel } = await import("../testing/memoryModel.js");
  return { default: createMemoryModel({ name: "StockItem" }) };
});
vi.mock("../models/PrintJob.js", async () => {
  const { createMemoryModel } = await import("../testing/memoryModel.js");
  return { default: createMemoryModel({ name: "PrintJob" }) };
});
vi.mock("../models/User.js", async () => {
  const { createMemoryModel } = await import("../testing/memoryModel.js");
  return { default: createMemoryModel({ name: "User" }) };
});
vi.mock("../db/transaction.js", () => ({
  runInMongoTransaction: vi.fn(async (work) => work(null, { atomic: false })),
}));
vi.mock("../config/db.js", () => ({ connectDB: vi.fn(async () => {}) }));
vi.mock("../config/paynet.js", () => ({
  assertPaynetConfigured: () => ({
    sandbox: true,
    publicBaseUrl: "https://shop.test",
    sessionTtlMinutes: 30,
    posType: 5,
  }),
  getPaynetCallbackUrl: () => "https://shop.test/api/payments/paynet/callback",
  getPaynetReturnUrl: () => "https://shop.test/api/payments/paynet/return",
}));
vi.mock("./paynetService.js", async (importOriginal) => ({
  ...(await importOriginal()),
  checkPaynetTransaction: vi.fn(),
  createPaynetMailOrder: vi.fn(async () => ({ paymentUrl: "https://paynet.test/pay" })),
}));
vi.mock("./emailService.js", async (importOriginal) => ({
  ...(await importOriginal()),
  sendOrderAdminEmail: vi.fn(async () => ({ ok: true })),
  sendOrderCustomerEmail: vi.fn(async () => ({ ok: true })),
}));
vi.mock("./smsService.js", () => ({ sendOrderReceivedSms: vi.fn(async () => ({ ok: true })) }));
vi.mock("./mail/paymentReview.js", () => ({
  sendPaymentReviewAdminEmail: vi.fn(async () => ({ ok: true })),
  sendOrderAttentionAdminEmail: vi.fn(async () => ({ ok: true })),
}));
vi.mock("./alertService.js", () => ({ notifyAlert: vi.fn(async () => true) }));
vi.mock("./printJobService.js", async (importOriginal) => ({
  ...(await importOriginal()),
  syncPrintJobsForOrder: vi.fn(async () => null),
}));
vi.mock("./adminNotificationService.js", () => ({
  maybeCreateLowStockNotification: vi.fn(async () => null),
  createAdminNotification: vi.fn(async () => null),
}));
vi.mock("../utils/couponEngine.js", async (importOriginal) => ({
  ...(await importOriginal()),
  consumeCouponAfterSuccess: vi.fn(async () => null),
  restoreCouponAfterReversal: vi.fn(async () => null),
}));
vi.mock("../controllers/orderController.js", async (importOriginal) => ({
  ...(await importOriginal()),
  buildOrderPreparation: vi.fn(),
}));

const PaynetSession = (await import("../models/PaynetSession.js")).default;
const Order = (await import("../models/Order.js")).default;
const StockItem = (await import("../models/StockItem.js")).default;
const { buildOrderPreparation } = await import("../controllers/orderController.js");
const { checkPaynetTransaction } = await import("./paynetService.js");
const { consumeCouponAfterSuccess } = await import("../utils/couponEngine.js");
const { sendOrderAdminEmail, sendOrderCustomerEmail } = await import("./emailService.js");
const { notifyAlert } = await import("./alertService.js");
const { sendPaymentReviewAdminEmail, sendOrderAttentionAdminEmail } = await import(
  "./mail/paymentReview.js"
);
const {
  initializePaynetPayment,
  handlePaynetCallback,
  handlePaynetReturn,
  getPaynetPaymentStatus,
} = await import("../controllers/paynetController.js");
const { expireDuePaynetSessions } = await import("./paynetSessionLifecycle.js");
const { validateBody } = await import("../middleware/validate.js");
const { paynetInitializeSchema } = await import("../validation/schemas.js");
const {
  recheckStalePaynetSessions,
  settleDuePendingPaynetSessions,
  convertReviewSessionToOrder,
  retryPendingReviewNotifications,
} = await import("./paynetPaymentProcessor.js");
const { resolvePaynetReviewSession, parkPaynetSessionForReview } = await import(
  "./paynetSessionLifecycle.js"
);

// ─── fixtures ────────────────────────────────────────────────────────────────

const PRODUCT_ID = new mongoose.Types.ObjectId();
const catalog = { price: 100, broken: false };

function preparedFor() {
  if (catalog.broken) {
    throw Object.assign(new Error("Ürün bulunamadı"), { status: 404 });
  }
  const price = catalog.price;
  const orderItems = [
    {
      kind: "product",
      ref: PRODUCT_ID,
      name: "Şeffaf Kılıf",
      unitPrice: price,
      originalUnitPrice: price,
      qty: 1,
      image: "",
      selections: [],
      variant: { color: null, size: null, attribute: null },
      pricing: null,
    },
  ];
  return {
    summary: { subtotal: price, shipping: 0, discountAmount: 0, total: price, currency: "TRY", items: [] },
    details: {
      userId: null,
      addressSnap: { fullName: "Ayşe Yılmaz", phone: "05321234567", city: "Kütahya", addressLine: "Merkez" },
      orderItems,
      subtotal: price,
      shipping: 0,
      shippingName: "Standart Kargo",
      total: price,
      couponSummary: null,
      couponContext: null,
      pricingSummary: null,
      catalogNeedMap: new Map([[String(PRODUCT_ID), new Map([["||", { qty: 1, index: 0 }]])]]),
      setNeedMap: new Map(),
      productMap: new Map([[String(PRODUCT_ID), { name: "Şeffaf Kılıf", images: [] }]]),
      productStockMap: new Map(),
    },
  };
}

function makeRes() {
  const res = {
    statusCode: 200,
    headers: {},
    body: null,
    status(code) {
      res.statusCode = code;
      return res;
    },
    setHeader(key, value) {
      res.headers[key] = value;
      return res;
    },
    json(body) {
      res.body = body;
      return res;
    },
    send(body) {
      res.body = body;
      return res;
    },
  };
  return res;
}

function stockQty() {
  return StockItem.all()[0].qtyOnHand;
}

function setStock(qty) {
  const row = StockItem.store.values().next().value;
  row.qtyOnHand = qty;
}

const consent = { accepted: true, version: "2026-12-01" };

async function initialize({
  email = "ayse@example.com",
  legalConsent = consent,
  identityNumber,
  addressLine = "Merkez",
  ip = "203.0.113.7",
  expectedTotal,
  note,
  headers = {},
} = {}) {
  const res = makeRes();
  const req = {
    body: {
      items: [{ kind: "product", id: String(PRODUCT_ID), qty: 1 }],
      addressSnapshot: { fullName: "Ayşe Yılmaz", phone: "05321234567", city: "Kütahya", addressLine },
      guestCustomer: { fullName: "Ayşe Yılmaz", email, phone: "05321234567" },
      legalConsent,
      identityNumber,
      expectedTotal,
      note,
    },
    userId: null,
    ip,
    headers,
  };
  // Same chain as the route: the body is validated (and stripped) first.
  let passed = false;
  validateBody(paynetInitializeSchema)(req, res, () => {
    passed = true;
  });
  if (!passed) return res;
  await initializePaynetPayment(req, res);
  return res;
}

function latestSession() {
  return PaynetSession.all().sort((a, b) => b.createdAt - a.createdAt)[0];
}

function paynetSays(row) {
  checkPaynetTransaction.mockImplementation(async () => ({ row, rows: [row] }));
}

function paidRow(ref, overrides = {}) {
  return { reference_no: ref, is_succeed: true, xact_id: "X1", amount: 100, currency: "TRY", ...overrides };
}

async function callback(ref, { succeed = true, xact = "X1", browser = false } = {}) {
  const res = makeRes();
  await handlePaynetCallback(
    {
      method: "POST",
      body: { reference_no: ref, is_succeed: succeed ? "true" : "false", xact_id: xact, amount: "100" },
      query: {},
      headers: { accept: browser ? "text/html" : "application/json" },
    },
    res
  );
  return res;
}

async function browserReturn(query) {
  const res = makeRes();
  await handlePaynetReturn({ method: "GET", query, body: {}, headers: { accept: "text/html" } }, res);
  return res;
}

beforeEach(() => {
  PaynetSession.reset();
  Order.reset();
  StockItem.reset();
  StockItem.insert({
    ownerModel: "Product",
    owner: PRODUCT_ID,
    comboKey: "p|||",
    color: null,
    size: null,
    attributeValue: null,
    qtyOnHand: 5,
    isActive: true,
  });
  catalog.price = 100;
  catalog.broken = false;
  vi.clearAllMocks();
  buildOrderPreparation.mockImplementation(async () => preparedFor());
  sendOrderAdminEmail.mockImplementation(async () => ({ ok: true }));
});

// ─── tests ───────────────────────────────────────────────────────────────────

describe("initialize", () => {
  it("requires the legal consent and stores it on the session", async () => {
    const rejected = await initialize({ legalConsent: { accepted: false, version: "x" } });
    expect(rejected.statusCode).toBe(400);
    expect(rejected.body.message).toBe(
      "Ön bilgilendirme formu ve mesafeli satış sözleşmesini onaylamanız gerekiyor."
    );
    expect(PaynetSession.all()).toHaveLength(0);

    const res = await initialize();
    expect(res.statusCode).toBe(200);
    const session = latestSession();
    expect(session.legalConsent).toMatchObject({ version: "2026-12-01", ip: "203.0.113.7" });
    expect(session.legalConsent.acceptedAt).toBeInstanceOf(Date);
    expect(session.orderSnapshot.items[0]).toMatchObject({ name: "Şeffaf Kılıf", unitPrice: 100 });
    expect(stockQty()).toBe(4);
  });

  it("rejects an invalid T.C. kimlik number and keeps an empty one as the e-arşiv default", async () => {
    const rejected = await initialize({ identityNumber: "12345678901" });
    expect(rejected.statusCode).toBe(400);
    expect(rejected.body.message).toBe("Geçerli bir T.C. kimlik numarası girin.");
    expect(PaynetSession.all()).toHaveLength(0);

    const res = await initialize({ identityNumber: "" });
    expect(res.statusCode).toBe(200);
  });

  it("answers 401 (so the client refreshes) when a sent token did not resolve to a user", async () => {
    const res = await initialize({ headers: { authorization: "Bearer expired.jwt.token" } });
    expect(res.statusCode).toBe(401);
    expect(PaynetSession.all()).toHaveLength(0);
  });

  it("caps bursts of payment sessions from one client IP", async () => {
    vi.stubEnv("PAYNET_MAX_OPEN_SESSIONS_PER_IP", "3");
    try {
      for (const email of ["a@example.com", "b@example.com", "c@example.com"]) {
        expect((await initialize({ email })).statusCode).toBe(200);
      }
      expect(stockQty()).toBe(2);
      const res = await initialize({ email: "d@example.com" });
      expect(res.statusCode).toBe(429);
      expect(stockQty()).toBe(2);
      expect(PaynetSession.all()).toHaveLength(3);
      // Another address in a different IPv6 /64 is not affected.
      expect((await initialize({ email: "e@example.com", ip: "2a02:ff0:9:9::1" })).statusCode).toBe(200);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("lets a customer edit the checkout a few times, then caps their open sessions", async () => {
    vi.stubEnv("PAYNET_MAX_OPEN_SESSIONS_PER_CUSTOMER", "3");
    // Each edited address makes a new checkout fingerprint.
    buildOrderPreparation.mockImplementation(async ({ addressSnapshot }) => {
      const prepared = preparedFor();
      prepared.details.addressSnap = { ...prepared.details.addressSnap, addressLine: addressSnapshot.addressLine };
      return prepared;
    });
    try {
      for (const addressLine of ["Merkez 1", "Merkez 2", "Merkez 3"]) {
        expect((await initialize({ addressLine })).statusCode).toBe(200);
      }
      expect(PaynetSession.all()).toHaveLength(3);
      const res = await initialize({ addressLine: "Merkez 4" });
      expect(res.statusCode).toBe(429);
      // Sessions opened elsewhere with the same guest e-mail do not block a
      // guest checkout from another IP.
      expect((await initialize({ addressLine: "Merkez 5", ip: "198.51.100.9" })).statusCode).toBe(200);
      // A different customer behind the same shared IP can still pay.
      expect((await initialize({ email: "other@example.com" })).statusCode).toBe(200);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("does not block real customers who share one IP with the default limits", async () => {
    for (const email of ["a@example.com", "b@example.com", "c@example.com", "d@example.com", "e@example.com"]) {
      expect((await initialize({ email })).statusCode).toBe(200);
    }
  });

  it("refuses to charge a total that differs from the one the customer accepted", async () => {
    catalog.price = 125;
    const res = await initialize({ expectedTotal: 100 });
    expect(res.statusCode).toBe(409);
    expect(res.body).toMatchObject({ code: "PRICE_CHANGED", summary: { total: 125 } });
    expect(PaynetSession.all()).toHaveLength(0);
    expect(stockQty()).toBe(5);

    const ok = await initialize({ expectedTotal: 125 });
    expect(ok.statusCode).toBe(200);
  });

  it("reuses the customer's own session when they pay again for the last unit", async () => {
    setStock(1);
    // Like the real preparation: stock the caller already holds counts as available.
    buildOrderPreparation.mockImplementation(async ({ addressSnapshot, reservedStockEntries = [] }) => {
      const held = reservedStockEntries.reduce((sum, entry) => sum + Number(entry.qty || 0), 0);
      if (stockQty() + held < 1) {
        throw Object.assign(new Error("Ürün için yeterli stok yok"), { status: 400 });
      }
      const prepared = preparedFor();
      prepared.details.addressSnap = { ...prepared.details.addressSnap, addressLine: addressSnapshot.addressLine };
      return prepared;
    });

    const first = await initialize();
    expect(first.statusCode).toBe(200);
    expect(stockQty()).toBe(0);

    const again = await initialize();
    expect(again.statusCode).toBe(200);
    expect(again.body.payment).toMatchObject({ reused: true });
    expect(PaynetSession.all()).toHaveLength(1);

    // A different checkout still needs free stock of its own.
    const other = await initialize({ addressLine: "Başka adres" });
    expect(other.statusCode).toBe(400);
    expect(PaynetSession.all()).toHaveLength(1);

    // Someone else's held stock never counts for this customer.
    const stranger = await initialize({ email: "baska@example.com" });
    expect(stranger.statusCode).toBe(400);
  });

  it("pays again for the last unit right after the customer's own session expired", async () => {
    setStock(1);
    buildOrderPreparation.mockImplementation(async ({ reservedStockEntries = [] }) => {
      const held = reservedStockEntries.reduce((sum, entry) => sum + Number(entry.qty || 0), 0);
      if (stockQty() + held < 1) {
        throw Object.assign(new Error("Ürün için yeterli stok yok"), { status: 400 });
      }
      return preparedFor();
    });

    expect((await initialize()).statusCode).toBe(200);
    expect(stockQty()).toBe(0);
    // Expired, but the maintenance tick has not closed it yet. Paynet has no
    // payment for it.
    checkPaynetTransaction.mockRejectedValue(
      Object.assign(new Error("Paynet transaction check boş sonuç döndü"), { code: "PAYNET_NO_TRANSACTION" })
    );
    const old = latestSession();
    PaynetSession.store.get(String(old._id)).expiresAt = new Date(Date.now() - 1000);

    const again = await initialize();
    expect(again.statusCode).toBe(200);
    expect(again.body.payment.reused).toBeFalsy();
    expect(PaynetSession.all().find((row) => String(row._id) === String(old._id)).status).toBe("expired");
    expect(stockQty()).toBe(0);
  });

  it("keeps the T.C. kimlik, note and consent entered when paying again for the same cart", async () => {
    const first = await initialize({ identityNumber: "" });
    expect(first.statusCode).toBe(200);
    expect(latestSession().identityNumber).toBe("11111111111");

    const again = await initialize({ identityNumber: "10000000146", note: "Kapıya bırakın" });
    expect(again.statusCode).toBe(200);
    expect(again.body.payment).toMatchObject({ reused: true, paymentUrl: first.body.payment.paymentUrl });
    expect(PaynetSession.all()).toHaveLength(1);
    const session = latestSession();
    expect(session.identityNumber).toBe("10000000146");
    expect(session.note).toBe("Kapıya bırakın");
    expect(session.legalConsent).toMatchObject({ version: "2026-12-01" });
    expect(stockQty()).toBe(4);
  });

  it("opens a new session when a set's component selection changes", async () => {
    const pick = { color: "Siyah" };
    buildOrderPreparation.mockImplementation(async () => {
      const prepared = preparedFor();
      prepared.details.orderItems[0].selections = [
        { productId: String(PRODUCT_ID), color: pick.color, size: null, attribute: null, qtyInSet: 1 },
      ];
      return prepared;
    });

    expect((await initialize()).statusCode).toBe(200);
    expect((await initialize()).body.payment.reused).toBe(true);
    pick.color = "Beyaz";
    const changed = await initialize();
    expect(changed.statusCode).toBe(200);
    expect(changed.body.payment.reused).toBeFalsy();
    expect(PaynetSession.all()).toHaveLength(2);
  });

  it("reuses the winning session when two identical initializes race", async () => {
    const realCreate = PaynetSession.create;
    const createSpy = vi.spyOn(PaynetSession, "create").mockImplementationOnce(async ([doc]) => {
      // The parallel request commits first with the same fingerprint.
      PaynetSession.insert({ ...doc, referanceNo: "WINNER", paymentUrl: "https://paynet.test/winner" });
      throw Object.assign(new Error("E11000 duplicate key error"), { code: 11000 });
    });
    try {
      const res = await initialize();
      expect(res.statusCode).toBe(200);
      expect(res.body.payment).toMatchObject({ paymentUrl: "https://paynet.test/winner", reused: true });
      // The loser's reservation was handed back; only the winner holds stock.
      expect(stockQty()).toBe(5);
    } finally {
      createSpy.mockRestore();
      PaynetSession.create = realCreate;
    }
  });
});

describe("callback success", () => {
  it("flags the order when the coupon limit was already used up", async () => {
    await initialize();
    const stored = PaynetSession.store.get(String(latestSession()._id));
    stored.user = new mongoose.Types.ObjectId();
    stored.orderSnapshot.couponContext = { couponId: String(new mongoose.Types.ObjectId()), code: "TEKSEFER" };
    consumeCouponAfterSuccess.mockRejectedValueOnce(new Error("Kupon kullanım limiti doldu"));
    paynetSays(paidRow(stored.referanceNo));

    const res = await callback(stored.referanceNo);

    expect(res.body).toMatchObject({ ok: true, code: "ORDER_CREATED" });
    const orders = Order.all();
    expect(orders).toHaveLength(1);
    expect(orders[0].flags).toMatchObject({ couponNotConsumed: "TEKSEFER", possibleDuplicatePayment: false });
    await vi.waitFor(() => expect(sendOrderAttentionAdminEmail).toHaveBeenCalledTimes(1));
  });

  it("creates one paid order from the session and commits the reservation", async () => {
    await initialize();
    const { referanceNo } = latestSession();
    paynetSays(paidRow(referanceNo));

    const res = await callback(referanceNo);

    expect(res.body).toMatchObject({ ok: true, code: "ORDER_CREATED" });
    const orders = Order.all();
    expect(orders).toHaveLength(1);
    expect(orders[0]).toMatchObject({
      status: "paid",
      total: 100,
      flags: null,
      legalConsent: { version: "2026-12-01", ip: "203.0.113.7" },
    });
    expect(orders[0].payment).toMatchObject({ status: "success", amount: 100, txnId: "X1" });
    expect(latestSession()).toMatchObject({ status: "success", finalizingAt: null });
    expect(latestSession().stockReservation.state).toBe("committed");
    expect(stockQty()).toBe(4);
    expect(sendOrderCustomerEmail).toHaveBeenCalledTimes(1);
  });

  it("is idempotent for a duplicate callback", async () => {
    await initialize();
    const { referanceNo } = latestSession();
    paynetSays(paidRow(referanceNo));

    await callback(referanceNo);
    const second = await callback(referanceNo);

    expect(second.body).toMatchObject({ ok: true, code: "ALREADY_DONE" });
    expect(Order.all()).toHaveLength(1);
    expect(sendOrderCustomerEmail).toHaveBeenCalledTimes(1);
  });

  it("creates exactly one order when callback and browser return race", async () => {
    await initialize();
    const { referanceNo } = latestSession();
    paynetSays(paidRow(referanceNo));

    const [cb, ret] = await Promise.all([
      callback(referanceNo),
      browserReturn({ ref: referanceNo, status: "success", xact_id: "X1", amount: "100", is_succeed: "true" }),
    ]);

    expect(Order.all()).toHaveLength(1);
    expect(cb.body.ok).toBe(true);
    expect(ret.headers.Location).toBe(`https://shop.test/checkout/success?status=paid&ref=${referanceNo}`);
    expect(stockQty()).toBe(4);
  });

  it("keeps working when an order e-mail fails after the commit", async () => {
    sendOrderAdminEmail.mockImplementation(async () => {
      throw new Error("smtp down");
    });
    await initialize();
    const { referanceNo } = latestSession();
    paynetSays(paidRow(referanceNo));

    const res = await callback(referanceNo);

    expect(res.body.ok).toBe(true);
    expect(latestSession().status).toBe("success");
    expect(sendPaymentReviewAdminEmail).not.toHaveBeenCalled();
  });

  it("redirects the browser with the payment reference only", async () => {
    await initialize();
    const { referanceNo } = latestSession();
    paynetSays(paidRow(referanceNo));

    const res = await callback(referanceNo, { browser: true });

    expect(res.statusCode).toBe(303);
    expect(res.headers.Location).toBe(`https://shop.test/checkout/success?status=paid&ref=${referanceNo}`);
    expect(res.headers.Location).not.toMatch(/email|@|message/);
  });
});

describe("hard safety nets", () => {
  it.each([
    ["amount below the total", { amount: 90 }, "AMOUNT_MISMATCH"],
    ["missing verified amount", { amount: undefined }, "AMOUNT_MISMATCH"],
    ["currency other than TRY", { currency: "USD" }, "CURRENCY_MISMATCH"],
    ["reference mismatch", { reference_no: "pn_someone_else" }, "REFERENCE_MISMATCH"],
  ])("parks the payment on %s", async (_label, overrides, code) => {
    await initialize();
    const { referanceNo } = latestSession();
    paynetSays(paidRow(referanceNo, overrides));

    const res = await callback(referanceNo, { browser: true });

    expect(Order.all()).toHaveLength(0);
    const session = latestSession();
    expect(session.status).toBe("manual_review");
    expect(session.lastError.code).toBe(code);
    expect(session.stockReservation.state).toBe("reserved");
    expect(sendPaymentReviewAdminEmail).toHaveBeenCalledTimes(1);
    expect(notifyAlert).toHaveBeenCalledTimes(1);
    expect(notifyAlert.mock.calls[0][0].details).toMatchObject({ referanceNo, code });
    expect(notifyAlert.mock.calls[0][0].level).toBe("critical");
    expect(res.headers.Location).toBe(`https://shop.test/checkout/success?status=review&ref=${referanceNo}`);
  });

  it("records a verified orphan payment once and e-mails the owner", async () => {
    paynetSays(paidRow("pn_unknown", { amount: 250 }));

    const first = await callback("pn_unknown");
    const second = await callback("pn_unknown");

    expect(first.body.code).toBe("MANUAL_REVIEW");
    expect(second.body.code).toBe("MANUAL_REVIEW");
    const [orphan] = PaynetSession.all();
    expect(orphan).toMatchObject({ referanceNo: "pn_unknown", status: "manual_review", orphan: true });
    expect(orphan.lastError.code).toBe("ORPHAN_PAYMENT");
    expect(sendPaymentReviewAdminEmail).toHaveBeenCalledTimes(1);
    expect(notifyAlert).toHaveBeenCalledTimes(1);
    expect(notifyAlert.mock.calls[0][0]).toMatchObject({ level: "critical", title: "Sahipsiz ödeme incelemede" });
  });

  it("ignores an unknown reference Paynet does not confirm", async () => {
    paynetSays({ reference_no: "pn_forged", is_succeed: false });

    const res = await callback("pn_forged");

    expect(res.body.code).toBe("SESSION_NOT_FOUND");
    expect(PaynetSession.all()).toHaveLength(0);
    expect(sendPaymentReviewAdminEmail).not.toHaveBeenCalled();
  });
});

describe("auto-resolved cases", () => {
  it("creates the order for a late payment after the session expired", async () => {
    await initialize();
    const session = latestSession();
    PaynetSession.store.get(String(session._id)).expiresAt = new Date(Date.now() - 1000);
    await expireDuePaynetSessions({ now: new Date() });
    expect(latestSession().status).toBe("expired");
    expect(stockQty()).toBe(5);

    paynetSays(paidRow(session.referanceNo));
    const res = await callback(session.referanceNo);

    expect(res.body.code).toBe("ORDER_CREATED");
    const [order] = Order.all();
    expect(order.flags).toBeNull();
    expect(stockQty()).toBe(4);
    expect(order.accounting.stockUsage[0]).toMatchObject({ qty: 1 });
  });

  it("uses the charged totals when prices changed after initialize", async () => {
    await initialize();
    const { referanceNo } = latestSession();
    catalog.price = 120;
    paynetSays(paidRow(referanceNo));

    await callback(referanceNo);

    const [order] = Order.all();
    expect(order.total).toBe(100);
    expect(order.items[0].unitPrice).toBe(100);
    expect(order.payment.amount).toBe(100);
  });

  it("creates the order from the snapshot when the product was removed", async () => {
    await initialize();
    const { referanceNo } = latestSession();
    catalog.broken = true;
    paynetSays(paidRow(referanceNo));

    const res = await callback(referanceNo);

    expect(res.body.code).toBe("ORDER_CREATED");
    expect(Order.all()[0].items[0].name).toBe("Şeffaf Kılıf");
  });

  it("flags a stock shortfall and still creates the paid order", async () => {
    await initialize();
    const session = latestSession();
    PaynetSession.store.get(String(session._id)).expiresAt = new Date(Date.now() - 1000);
    await expireDuePaynetSessions({ now: new Date() });
    setStock(0);

    paynetSays(paidRow(session.referanceNo));
    await callback(session.referanceNo);

    const [order] = Order.all();
    expect(order.status).toBe("paid");
    expect(order.flags.stockShortfall).toEqual([
      expect.objectContaining({ productName: "Şeffaf Kılıf", requested: 1, deducted: 0, missing: 1 }),
    ]);
    expect(stockQty()).toBe(0);
    expect(sendOrderAttentionAdminEmail).toHaveBeenCalledTimes(1);
  });

  it("flags a possible duplicate payment for the same customer and items", async () => {
    await initialize();
    const first = latestSession();
    PaynetSession.store.get(String(first._id)).fingerprintKey = null;
    paynetSays(paidRow(first.referanceNo));
    await callback(first.referanceNo);

    await initialize();
    const second = latestSession();
    expect(second.referanceNo).not.toBe(first.referanceNo);
    paynetSays(paidRow(second.referanceNo, { xact_id: "X2" }));
    await callback(second.referanceNo, { xact: "X2" });

    const orders = Order.all().sort((a, b) => a.createdAt - b.createdAt);
    expect(orders).toHaveLength(2);
    expect(orders[1].flags.possibleDuplicatePayment).toBe(true);
    expect(orders[1].flags.duplicateOrderNumbers).toEqual([orders[0].orderNumber]);
    expect(sendOrderAttentionAdminEmail).toHaveBeenCalledTimes(1);
  });
});

describe("unverified signals", () => {
  it("does not close the session or release stock on an is_succeed=false callback", async () => {
    await initialize();
    const { referanceNo } = latestSession();

    const res = await callback(referanceNo, { succeed: false });

    expect(res.body.code).toBe("PAYMENT_NOT_SUCCEEDED");
    expect(latestSession().status).toBe("pending");
    expect(stockQty()).toBe(4);
    expect(checkPaynetTransaction).not.toHaveBeenCalled();
  });

  it("does not close the session on a failed browser return and uses a fixed reason", async () => {
    await initialize();
    const { referanceNo } = latestSession();

    const res = await browserReturn({ ref: referanceNo, status: "failed", paynet_error_message: "<b>raw</b>" });

    expect(res.headers.Location).toBe(
      `https://shop.test/checkout/success?status=failed&ref=${referanceNo}&reason=failed`
    );
    expect(latestSession().status).toBe("pending");
    expect(stockQty()).toBe(4);
  });

  it("retries an unverifiable payment in the maintenance tick and then creates the order", async () => {
    await initialize();
    const { referanceNo, _id } = latestSession();
    checkPaynetTransaction.mockRejectedValue(Object.assign(new Error("timeout"), { code: "PAYNET_TIMEOUT" }));

    const res = await callback(referanceNo);
    expect(res.body.code).toBe("PENDING_VERIFICATION");
    expect(latestSession().status).toBe("callback_received");
    expect(sendPaymentReviewAdminEmail).not.toHaveBeenCalled();

    paynetSays(paidRow(referanceNo));
    const later = new Date(PaynetSession.get(_id).callbackAt.getTime() + 3 * 60 * 1000);
    const stats = await recheckStalePaynetSessions({ now: later });

    expect(stats.finalized).toBe(1);
    expect(Order.all()).toHaveLength(1);
  });

  it("parks a payment that stays unverifiable for 30 minutes", async () => {
    await initialize();
    const { referanceNo, _id } = latestSession();
    checkPaynetTransaction.mockRejectedValue(Object.assign(new Error("timeout"), { code: "PAYNET_TIMEOUT" }));
    await callback(referanceNo);

    const later = new Date(PaynetSession.get(_id).callbackAt.getTime() + 31 * 60 * 1000);
    await recheckStalePaynetSessions({ now: later });

    expect(latestSession()).toMatchObject({ status: "manual_review" });
    expect(latestSession().lastError.code).toBe("PAYNET_UNVERIFIABLE");
    expect(sendPaymentReviewAdminEmail).toHaveBeenCalledTimes(1);
    // Unconfirmed parks alert at "error" so they cannot drain the critical budget.
    expect(notifyAlert).toHaveBeenCalledTimes(1);
    expect(notifyAlert.mock.calls[0][0]).toMatchObject({ level: "error" });
  });

  it("closes a success signal Paynet never confirms and releases the stock", async () => {
    await initialize();
    const { referanceNo, _id } = latestSession();
    paynetSays({ reference_no: referanceNo, is_succeed: false });
    await callback(referanceNo);
    expect(latestSession().status).toBe("callback_received");

    const later = new Date(PaynetSession.get(_id).callbackAt.getTime() + 31 * 60 * 1000);
    await recheckStalePaynetSessions({ now: later });

    expect(latestSession().status).toBe("expired");
    expect(stockQty()).toBe(5);
    expect(sendPaymentReviewAdminEmail).not.toHaveBeenCalled();
  });
});

describe("admin review actions", () => {
  async function parkedSession() {
    await initialize();
    const { referanceNo } = latestSession();
    paynetSays(paidRow(referanceNo, { amount: 90 }));
    await callback(referanceNo);
    return latestSession();
  }

  it("converts a parked payment to an order once", async () => {
    const session = await parkedSession();

    const first = await convertReviewSessionToOrder(session._id, { adminId: null, note: "Kontrol edildi" });
    const second = await convertReviewSessionToOrder(session._id);

    expect(first).toMatchObject({ ok: true, alreadyDone: false });
    expect(second).toMatchObject({ ok: true, alreadyDone: true, orderId: first.orderId });
    expect(Order.all()).toHaveLength(1);
    expect(Order.all()[0].payment.amount).toBe(90);
    expect(latestSession()).toMatchObject({ status: "success" });
    expect(latestSession().review).toMatchObject({ resolution: "converted", note: "Kontrol edildi" });
  });

  it("marks a parked payment resolved and puts the stock back", async () => {
    const session = await parkedSession();
    expect(stockQty()).toBe(4);

    const resolved = await resolvePaynetReviewSession(session._id, { note: "İade edildi" });

    expect(resolved.status).toBe("resolved");
    expect(stockQty()).toBe(5);
    expect(await convertReviewSessionToOrder(session._id)).toMatchObject({ ok: false, status: 409 });
  });
});

describe("payment status endpoint", () => {
  it("reports paid with order lines and no personal data", async () => {
    await initialize();
    const { referanceNo } = latestSession();
    paynetSays(paidRow(referanceNo));
    await callback(referanceNo);

    const res = makeRes();
    await getPaynetPaymentStatus({ query: { ref: referanceNo } }, res);

    expect(res.body.state).toBe("paid");
    expect(res.body.isGuest).toBe(true);
    expect(res.body.order.items).toEqual([
      { name: "Şeffaf Kılıf", qty: 1, unitPrice: 100, lineTotal: 100 },
    ]);
    expect(res.body.order).toMatchObject({ couponCode: null, couponDiscount: 0 });
    expect(JSON.stringify(res.body)).not.toMatch(/ayse@example\.com|Kütahya/);
  });

  it("returns the coupon discount so the lines add up to the total charged", async () => {
    await initialize();
    const { referanceNo } = latestSession();
    paynetSays(paidRow(referanceNo));
    await callback(referanceNo);
    const [order] = Order.all();
    const stored = Order.store.get(String(order._id));
    stored.coupon = { code: "YILBASI" };
    stored.pricing = { ...(stored.pricing || {}), couponDiscountAmount: 10 };

    const res = makeRes();
    await getPaynetPaymentStatus({ query: { ref: referanceNo } }, res);

    expect(res.body.order).toMatchObject({ couponCode: "YILBASI", couponDiscount: 10 });
  });
});

describe("database realism", () => {
  it("stores verification as an object, never null, on a new session", async () => {
    await initialize();
    expect(latestSession().verification).toMatchObject({ attempts: 0, paidAmount: null });
  });

  it("still finalizes an older session saved with verification: null", async () => {
    await initialize();
    const { referanceNo, _id } = latestSession();
    PaynetSession.store.get(String(_id)).verification = null;
    paynetSays(paidRow(referanceNo));

    const res = await callback(referanceNo);

    expect(res.body.code).toBe("ORDER_CREATED");
    expect(latestSession().verification.attempts).toBe(1);
  });

  it("parks an older amount-mismatch session saved with verification: null", async () => {
    await initialize();
    const { referanceNo, _id } = latestSession();
    PaynetSession.store.get(String(_id)).verification = null;
    paynetSays(paidRow(referanceNo, { amount: 90 }));

    await callback(referanceNo);

    expect(latestSession()).toMatchObject({ status: "manual_review" });
    expect(latestSession().verification.paidAmount).toBe(90);
  });
});

describe("admin convert safety", () => {
  async function parkedForUnverifiable() {
    await initialize();
    const { referanceNo, _id } = latestSession();
    checkPaynetTransaction.mockRejectedValue(Object.assign(new Error("timeout"), { code: "PAYNET_TIMEOUT" }));
    await callback(referanceNo);
    const later = new Date(PaynetSession.get(_id).callbackAt.getTime() + 31 * 60 * 1000);
    await recheckStalePaynetSessions({ now: later });
    expect(latestSession().status).toBe("manual_review");
    return latestSession();
  }

  it("refuses to convert when Paynet says the payment did not go through", async () => {
    const session = await parkedForUnverifiable();
    paynetSays({ reference_no: session.referanceNo, is_succeed: false });

    const result = await convertReviewSessionToOrder(session._id, { force: true });

    expect(result).toMatchObject({ ok: false, status: 409, code: "PAYNET_NOT_SUCCEEDED" });
    expect(Order.all()).toHaveLength(0);
    expect(latestSession().status).toBe("manual_review");
  });

  it("asks for confirmation when Paynet cannot be reached and converts with force", async () => {
    const session = await parkedForUnverifiable();

    const first = await convertReviewSessionToOrder(session._id);
    expect(first).toMatchObject({ ok: false, status: 409, needsConfirmation: true });
    expect(Order.all()).toHaveLength(0);

    const forced = await convertReviewSessionToOrder(session._id, { force: true });
    expect(forced).toMatchObject({ ok: true, alreadyDone: false });
    expect(Order.all()[0].payment.amount).toBe(100);
  });

  it("uses the amount Paynet confirmed earlier when forcing a parked underpayment", async () => {
    await initialize();
    const { referanceNo, _id } = latestSession();
    paynetSays(paidRow(referanceNo, { amount: 90 }));
    await callback(referanceNo);
    checkPaynetTransaction.mockRejectedValue(Object.assign(new Error("timeout"), { code: "PAYNET_TIMEOUT" }));

    const forced = await convertReviewSessionToOrder(_id, { force: true });

    expect(forced.ok).toBe(true);
    expect(Order.all()[0].payment.amount).toBe(90);
  });
});

describe("finalize lease", () => {
  it("does not park or resolve a session while another request holds the lease", async () => {
    await initialize();
    const { referanceNo, _id } = latestSession();
    checkPaynetTransaction.mockRejectedValue(Object.assign(new Error("timeout"), { code: "PAYNET_TIMEOUT" }));
    await callback(referanceNo);
    const doc = PaynetSession.store.get(String(_id));
    doc.finalizingAt = new Date();

    expect(await parkPaynetSessionForReview(_id, { code: "PAYNET_UNVERIFIABLE" })).toBeNull();
    expect(latestSession().status).toBe("callback_received");

    doc.status = "manual_review";
    expect(await resolvePaynetReviewSession(_id, { note: "İade edildi" })).toBeNull();
    expect(latestSession().status).toBe("manual_review");
    expect(stockQty()).toBe(4);

    doc.finalizingAt = new Date(Date.now() - 3 * 60 * 1000);
    expect(await resolvePaynetReviewSession(_id, { note: "İade edildi" })).toMatchObject({ status: "resolved" });
  });

  it("rolls the order back when the session is closed while the order is written", async () => {
    await initialize();
    const { referanceNo, _id } = latestSession();
    paynetSays(paidRow(referanceNo));
    // Lease ran out and an admin resolved the session in the meantime.
    buildOrderPreparation.mockImplementation(async () => {
      const doc = PaynetSession.store.get(String(_id));
      doc.status = "resolved";
      return preparedFor();
    });

    const res = await callback(referanceNo);

    expect(res.body.code).toBe("RESOLVED");
    expect(Order.all()).toHaveLength(0);
    expect(latestSession()).toMatchObject({ status: "resolved", order: null });
    expect(sendOrderCustomerEmail).not.toHaveBeenCalled();
  });
});

describe("retry windows", () => {
  it("restarts the 30-minute window when a new success signal reopens verification", async () => {
    await initialize();
    const { referanceNo, _id } = latestSession();
    const doc = PaynetSession.store.get(String(_id));
    doc.callbackAt = new Date(Date.now() - 40 * 60 * 1000);
    checkPaynetTransaction.mockRejectedValue(Object.assign(new Error("timeout"), { code: "PAYNET_TIMEOUT" }));

    await callback(referanceNo);
    const fresh = PaynetSession.get(_id).callbackAt.getTime();
    expect(fresh).toBeGreaterThan(Date.now() - 60 * 1000);

    await recheckStalePaynetSessions({ now: new Date(fresh + 3 * 60 * 1000) });
    expect(latestSession().status).toBe("callback_received");
    expect(sendPaymentReviewAdminEmail).not.toHaveBeenCalled();
  });

  it("retries an owner e-mail left in 'sending' by a crashed process", async () => {
    await initialize();
    const { referanceNo, _id } = latestSession();
    paynetSays(paidRow(referanceNo, { amount: 90 }));
    await callback(referanceNo);
    const doc = PaynetSession.store.get(String(_id));
    doc.manualReviewNotification.state = "sending";
    doc.manualReviewNotification.lastAttemptAt = new Date(Date.now() - 10 * 60 * 1000);
    sendPaymentReviewAdminEmail.mockClear();

    await retryPendingReviewNotifications();

    expect(sendPaymentReviewAdminEmail).toHaveBeenCalledTimes(1);
    expect(sendPaymentReviewAdminEmail.mock.calls[0][0].paidAmount).toBe(90);
    expect(latestSession().manualReviewNotification.state).toBe("sent");
  });
});

describe("orphan details", () => {
  it("keys an xact-only orphan by Paynet's reference and keeps the paid amount", async () => {
    paynetSays({ reference_no: "pn_elsewhere", is_succeed: true, xact_id: "X9", amount: 250, currency: "TRY" });
    const res = makeRes();
    await handlePaynetCallback(
      { method: "POST", body: { xact_id: "X9", is_succeed: "true" }, query: {}, headers: { accept: "application/json" } },
      res
    );

    expect(res.body.code).toBe("MANUAL_REVIEW");
    const [orphan] = PaynetSession.all();
    expect(orphan).toMatchObject({ referanceNo: "pn_elsewhere", orphan: true });
    expect(orphan.pricing.total).toBe(250);
    expect(orphan.verification.paidAmount).toBe(250);
    expect(sendPaymentReviewAdminEmail.mock.calls[0][0].paidAmount).toBe(250);
  });
});

describe("expiry asks Paynet first", () => {
  async function expiredSession() {
    await initialize();
    const session = latestSession();
    const later = new Date(new Date(session.expiresAt).getTime() + 1000);
    return { ...session, later };
  }

  it("creates the order when Paynet shows a payment whose callback never arrived", async () => {
    const { referanceNo, later } = await expiredSession();
    paynetSays(paidRow(referanceNo));

    const stats = await settleDuePendingPaynetSessions({ now: later });

    expect(stats).toMatchObject({ finalized: 1, expired: 0 });
    expect(Order.all()).toHaveLength(1);
    expect(latestSession().status).toBe("success");
    expect(latestSession().stockReservation.state).toBe("committed");
    expect(stockQty()).toBe(4);
  });

  it("parks a paid session whose amount is short instead of expiring it", async () => {
    const { referanceNo, later } = await expiredSession();
    paynetSays(paidRow(referanceNo, { amount: 50 }));

    const stats = await settleDuePendingPaynetSessions({ now: later });

    expect(stats.parked).toBe(1);
    expect(latestSession().status).toBe("manual_review");
    expect(latestSession().lastError.code).toBe("AMOUNT_MISMATCH");
    expect(stockQty()).toBe(4);
  });

  it("expires and releases stock when Paynet has no payment", async () => {
    const { later } = await expiredSession();
    checkPaynetTransaction.mockRejectedValue(
      Object.assign(new Error("Paynet transaction check boş sonuç döndü"), { code: "PAYNET_NO_TRANSACTION" })
    );

    const stats = await settleDuePendingPaynetSessions({ now: later });

    expect(stats).toMatchObject({ expired: 1, released: 1 });
    expect(latestSession().status).toBe("expired");
    expect(stockQty()).toBe(5);
    expect(Order.all()).toHaveLength(0);
  });

  it.each([1, 12])("treats provider code %i (unsuccessful / nodata) as no payment", async (providerCode) => {
    const { later } = await expiredSession();
    checkPaynetTransaction.mockRejectedValue(
      Object.assign(new Error("Not found"), { code: "PAYNET_CHECK_REJECTED", providerCode })
    );

    await settleDuePendingPaynetSessions({ now: later });

    expect(latestSession().status).toBe("expired");
    expect(stockQty()).toBe(5);
  });

  it("expires an unpaid session when Paynet answers 404 'İşlem bulunamadı'", async () => {
    const { later } = await expiredSession();
    checkPaynetTransaction.mockRejectedValue(
      Object.assign(new Error("İşlem bulunamadı"), { code: "PAYNET_CHECK_REJECTED", providerCode: 12, httpStatus: 404 })
    );

    await settleDuePendingPaynetSessions({ now: later });

    expect(latestSession().status).toBe("expired");
    expect(stockQty()).toBe(5);
  });

  it.each([7, 8, 10, 11, null])(
    "keeps the session and its stock when the check fails with provider code %s",
    async (providerCode) => {
      const { later } = await expiredSession();
      checkPaynetTransaction.mockRejectedValue(
        Object.assign(new Error("check failed"), { code: "PAYNET_CHECK_REJECTED", providerCode })
      );

      const stats = await settleDuePendingPaynetSessions({ now: later });

      expect(stats.waiting).toBe(1);
      expect(latestSession().status).toBe("pending");
      expect(stockQty()).toBe(4);
    }
  );

  it("keeps the stock while Paynet is unreachable and parks the session after 30 minutes", async () => {
    const { _id, later } = await expiredSession();
    checkPaynetTransaction.mockRejectedValue(Object.assign(new Error("timeout"), { code: "PAYNET_TIMEOUT" }));

    const first = await settleDuePendingPaynetSessions({ now: later });
    expect(first.waiting).toBe(1);
    expect(latestSession().status).toBe("pending");
    expect(stockQty()).toBe(4);

    // Checked a moment ago: not asked again yet.
    const soon = new Date(later.getTime() + 10 * 1000);
    expect((await settleDuePendingPaynetSessions({ now: soon })).scanned).toBe(0);

    const overdue = new Date(later.getTime() + 31 * 60 * 1000);
    const stats = await settleDuePendingPaynetSessions({ now: overdue });
    expect(stats.parked).toBe(1);
    expect(PaynetSession.get(_id)).toMatchObject({ status: "manual_review" });
    expect(PaynetSession.get(_id).lastError.code).toBe("PAYNET_UNVERIFIABLE");
    expect(stockQty()).toBe(4);
    await vi.waitFor(() => expect(sendPaymentReviewAdminEmail).toHaveBeenCalledTimes(1));
  });

  it("keeps the stock on a Paynet HTTP error and parks the session after 30 minutes", async () => {
    const { _id, later } = await expiredSession();
    checkPaynetTransaction.mockRejectedValue(
      Object.assign(new Error("Paynet transaction check hatası: HTTP 500"), {
        code: "PAYNET_HTTP_ERROR", status: 502, httpStatus: 500,
      })
    );

    const first = await settleDuePendingPaynetSessions({ now: later });
    expect(first).toMatchObject({ waiting: 1, expired: 0 });
    expect(latestSession().status).toBe("pending");
    expect(stockQty()).toBe(4);

    const overdue = new Date(later.getTime() + 31 * 60 * 1000);
    const stats = await settleDuePendingPaynetSessions({ now: overdue });
    expect(stats.parked).toBe(1);
    expect(PaynetSession.get(_id).lastError.code).toBe("PAYNET_UNVERIFIABLE");
    expect(stockQty()).toBe(4);
    await vi.waitFor(() => expect(sendPaymentReviewAdminEmail).toHaveBeenCalledTimes(1));
  });

  it("refuses a new payment for a cart whose expired session was paid", async () => {
    const { referanceNo } = await expiredSession();
    const old = latestSession();
    PaynetSession.store.get(String(old._id)).expiresAt = new Date(Date.now() - 1000);
    paynetSays(paidRow(referanceNo));

    const again = await initialize();

    expect(again.statusCode).toBe(409);
    expect(Order.all()).toHaveLength(1);
  });
  it("refuses a new payment when Paynet showed the expired session paid but the order is not written yet", async () => {
    const { referanceNo } = await expiredSession();
    const old = latestSession();
    PaynetSession.store.get(String(old._id)).expiresAt = new Date(Date.now() - 1000);
    // Expiry check sees the payment, the verification call right after times out.
    checkPaynetTransaction
      .mockImplementationOnce(async () => ({ row: paidRow(referanceNo), rows: [paidRow(referanceNo)] }))
      .mockRejectedValue(Object.assign(new Error("timeout"), { code: "PAYNET_TIMEOUT" }));

    const first = await initialize();
    expect(first.statusCode).toBe(409);
    expect(PaynetSession.get(old._id).status).toBe("callback_received");

    const retry = await initialize();
    expect(retry.statusCode).toBe(409);
    expect(PaynetSession.all()).toHaveLength(1);
    expect(Order.all()).toHaveLength(0);
  });
});

describe("callback processing errors", () => {
  it("answers 500 so Paynet retries when processing fails", async () => {
    await initialize();
    const { referanceNo } = latestSession();
    paynetSays(paidRow(referanceNo));
    const spy = vi.spyOn(PaynetSession, "findOneAndUpdate").mockRejectedValueOnce(new Error("primary stepped down"));

    const res = await callback(referanceNo);

    expect(res.statusCode).toBe(500);
    spy.mockRestore();
    expect(latestSession().status).toBe("pending");
  });
});
