import { describe, expect, it, vi } from "vitest";

vi.mock("./paynetService.js", async (importOriginal) => ({
  ...(await importOriginal()),
  checkPaynetTransaction: vi.fn(),
}));

const { checkPaynetTransaction, pickPaynetTransactionRow } = await import("./paynetService.js");
const { evaluatePaidAmount, evaluatePaynetCheck, verifyPaynetPayment } = await import(
  "./paynetVerification.js"
);

describe("evaluatePaynetCheck", () => {
  const base = { reference_no: "pn_a", is_succeed: true, xact_id: "X1", amount: "149,90", currency: "TL" };

  it("verifies a successful row for our reference", () => {
    expect(evaluatePaynetCheck({ row: base, referanceNo: "PN_A" })).toMatchObject({
      outcome: "verified",
      txnId: "X1",
      amount: 149.9,
      currency: "TRY",
    });
  });

  it("treats a missing or failed row as not succeeded", () => {
    expect(evaluatePaynetCheck({ row: null, referanceNo: "pn_a" }).outcome).toBe("not_succeeded");
    expect(evaluatePaynetCheck({ row: { ...base, is_succeed: "false" }, referanceNo: "pn_a" }).outcome).toBe(
      "not_succeeded"
    );
  });

  it("flags a reference mismatch", () => {
    expect(evaluatePaynetCheck({ row: base, referanceNo: "pn_b" })).toMatchObject({
      outcome: "mismatch",
      reason: "reference",
      // kept so an orphan record shows what was paid and for which reference
      rowReference: "pn_a",
      amount: 149.9,
      currency: "TRY",
      txnId: "X1",
    });
  });

  it("flags an xact mismatch when the row has no reference", () => {
    const row = { ...base, reference_no: "" };
    expect(evaluatePaynetCheck({ row, referanceNo: "pn_a", requestedXactId: "X9" }).outcome).toBe("mismatch");
    expect(evaluatePaynetCheck({ row, referanceNo: "pn_a", requestedXactId: "X1" }).outcome).toBe("verified");
  });

  it("parses amount formats Paynet may use", () => {
    const amount = (value) => evaluatePaynetCheck({ row: { ...base, amount: value }, referanceNo: "pn_a" }).amount;
    expect(amount(100)).toBe(100);
    expect(amount("1.234,56")).toBe(1234.56);
    expect(amount("1,234.56")).toBe(1234.56);
    expect(amount(undefined)).toBe(0);
  });
});

describe("evaluatePaidAmount", () => {
  it("accepts the total, an overpayment and a 1 kuruş rounding gap", () => {
    expect(evaluatePaidAmount({ verified: { amount: 100, currency: "TRY" }, expectedTotal: 100 }).ok).toBe(true);
    expect(evaluatePaidAmount({ verified: { amount: 104.5, currency: "TRY" }, expectedTotal: 100 }).ok).toBe(true);
    expect(evaluatePaidAmount({ verified: { amount: 99.99, currency: "TRY" }, expectedTotal: 100 }).ok).toBe(true);
  });

  it("rejects an underpayment, a missing amount and a foreign currency", () => {
    expect(evaluatePaidAmount({ verified: { amount: 99.98, currency: "TRY" }, expectedTotal: 100 })).toEqual({
      ok: false,
      code: "AMOUNT_MISMATCH",
    });
    expect(evaluatePaidAmount({ verified: { amount: 0, currency: "TRY" }, expectedTotal: 100 }).code).toBe(
      "AMOUNT_MISMATCH"
    );
    expect(evaluatePaidAmount({ verified: { amount: 100, currency: "EUR" }, expectedTotal: 100 }).code).toBe(
      "CURRENCY_MISMATCH"
    );
  });
});

describe("verifyPaynetPayment", () => {
  it("classifies transport errors as unavailable and empty results as not succeeded", async () => {
    checkPaynetTransaction.mockRejectedValueOnce(Object.assign(new Error("x"), { code: "PAYNET_TIMEOUT" }));
    expect((await verifyPaynetPayment({ referanceNo: "pn_a" })).outcome).toBe("unavailable");

    checkPaynetTransaction.mockRejectedValueOnce(Object.assign(new Error("x"), { code: "PAYNET_NO_TRANSACTION" }));
    expect((await verifyPaynetPayment({ referanceNo: "pn_a" })).outcome).toBe("not_succeeded");
  });

  it("does not send the reference as an xact id", async () => {
    checkPaynetTransaction.mockResolvedValueOnce({ row: null });
    await verifyPaynetPayment({ referanceNo: "pn_a", xactId: "pn_a" });
    expect(checkPaynetTransaction).toHaveBeenLastCalledWith({ referenceNo: "pn_a", xactId: "" });
  });
});

describe("pickPaynetTransactionRow", () => {
  it("prefers the requested xact, then the newest successful row", () => {
    const rows = [
      { xact_id: "A", is_succeed: false, xact_date: "2026-12-08T10:05:00" },
      { xact_id: "B", is_succeed: true, xact_date: "2026-12-08T10:00:00" },
    ];
    expect(pickPaynetTransactionRow(rows, "A").xact_id).toBe("A");
    expect(pickPaynetTransactionRow(rows).xact_id).toBe("B");
    expect(pickPaynetTransactionRow([rows[0]]).xact_id).toBe("A");
  });
});
