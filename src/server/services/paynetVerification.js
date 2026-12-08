/**
 * Server-side confirmation of a Paynet payment. Callback and return payloads
 * are never trusted on their own: only the transaction check decides whether
 * money was taken, how much, and for which reference.
 */
import { checkPaynetTransaction, isPaynetRowSucceeded } from "./paynetService.js";

export const VERIFICATION_OUTCOMES = Object.freeze({
  VERIFIED: "verified",
  NOT_SUCCEEDED: "not_succeeded",
  MISMATCH: "mismatch",
  UNAVAILABLE: "unavailable",
});

const TRY_ALIASES = new Set(["", "TRY", "TL", "949"]);

function roundCurrency(value) {
  return Math.round(Number(value || 0) * 100) / 100;
}

function toMinorUnits(value) {
  return Math.round(Number(value || 0) * 100);
}

function parseAmount(value) {
  if (typeof value === "number") return value;
  const raw = String(value ?? "").trim();
  if (!raw) return 0;
  // Accept "1234.56", "1234,56", "1.234,56" and "1,234.56".
  let normalized = raw;
  if (raw.includes(",") && raw.includes(".")) {
    normalized =
      raw.lastIndexOf(",") > raw.lastIndexOf(".")
        ? raw.replace(/\./g, "").replace(",", ".")
        : raw.replace(/,/g, "");
  } else if (raw.includes(",")) {
    normalized = raw.replace(",", ".");
  }
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function normalizeCurrency(value) {
  const raw = String(value ?? "").trim().toUpperCase();
  return TRY_ALIASES.has(raw) ? "TRY" : raw;
}

function rowReference(row) {
  return String(row?.reference_no || row?.agent_reference || row?.referenceNo || "")
    .trim()
    .toLowerCase();
}

/**
 * Pure decision on a transaction-check row.
 *
 * @param {object} params
 * @param {object|null} params.row - row picked by checkPaynetTransaction
 * @param {string} params.referanceNo - our session reference
 * @param {string} [params.requestedXactId] - xact id the callback named
 */
export function evaluatePaynetCheck({ row, referanceNo, requestedXactId = "" }) {
  if (!row || !isPaynetRowSucceeded(row)) {
    return { outcome: VERIFICATION_OUTCOMES.NOT_SUCCEEDED };
  }

  const ours = String(referanceNo || "").trim().toLowerCase();
  const theirs = rowReference(row);
  const rowXact = String(row?.xact_id || "").trim();
  const wantedXact = String(requestedXactId || "").trim();

  // What Paynet says was paid, kept on mismatches too so the owner can see the
  // amount and match the payment to the right reference.
  const paid = {
    amount: roundCurrency(parseAmount(row?.amount)),
    currency: normalizeCurrency(row?.currency),
    txnId: rowXact || wantedXact || "",
    rowReference: String(row?.reference_no || row?.agent_reference || row?.referenceNo || "").trim(),
  };

  if (theirs && theirs !== ours) {
    return { outcome: VERIFICATION_OUTCOMES.MISMATCH, reason: "reference", ...paid };
  }
  // A row we cannot tie to our reference must at least be the transaction
  // the notification named.
  if (!theirs && wantedXact && rowXact && rowXact !== wantedXact) {
    return { outcome: VERIFICATION_OUTCOMES.MISMATCH, reason: "xact", rowXactId: rowXact, ...paid };
  }

  return {
    outcome: VERIFICATION_OUTCOMES.VERIFIED,
    txnId: rowXact || wantedXact || String(referanceNo || "").trim(),
    authorizationCode: String(row?.authorization_code || "").trim(),
    amount: roundCurrency(parseAmount(row?.amount)),
    currency: normalizeCurrency(row?.currency),
    installments: Number(row?.instalment || 0) || 0,
  };
}

/**
 * The three amount rules that may park a verified payment. The amount comes
 * from the transaction check only; a missing amount counts as 0.
 */
export function evaluatePaidAmount({ verified, expectedTotal }) {
  if (normalizeCurrency(verified?.currency) !== "TRY") {
    return { ok: false, code: "CURRENCY_MISMATCH" };
  }
  // Installment surcharges make the paid amount higher; 1 kuruş tolerance.
  if (toMinorUnits(verified?.amount) < toMinorUnits(expectedTotal) - 1) {
    return { ok: false, code: "AMOUNT_MISMATCH" };
  }
  return { ok: true };
}

/**
 * Calls Paynet and classifies the answer. Never throws.
 */
export async function verifyPaynetPayment({ referanceNo, xactId = "" }) {
  const wantedXact = xactId && xactId !== referanceNo ? String(xactId).trim() : "";
  try {
    const { row } = await checkPaynetTransaction({ referenceNo: referanceNo, xactId: wantedXact });
    return evaluatePaynetCheck({ row, referanceNo, requestedXactId: wantedXact });
  } catch (error) {
    if (error?.code === "PAYNET_NO_TRANSACTION") {
      return { outcome: VERIFICATION_OUTCOMES.NOT_SUCCEEDED, error: error.message };
    }
    return {
      outcome: VERIFICATION_OUTCOMES.UNAVAILABLE,
      error: error?.message || String(error),
      errorCode: error?.code || null,
      providerCode: error?.providerCode ?? null,
    };
  }
}
