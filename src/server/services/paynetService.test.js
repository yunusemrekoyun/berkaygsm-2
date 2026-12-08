import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkPaynetTransaction, createPaynetMailOrder, isPaynetNotPaidCode } from "./paynetService.js";

const mocks = vi.hoisted(() => ({
  logger: { error: vi.fn(), info: vi.fn() },
  config: {
    baseUrl: "https://paynet.example",
    secretKey: "test-secret-never-log",
  },
}));

vi.mock("../config/paynet.js", () => ({
  assertPaynetConfigured: () => mocks.config,
}));
vi.mock("../utils/logger.js", () => ({ logger: mocks.logger }));

const mailorder = {
  referenceNo: "pn_test",
  amount: 149.99,
  confirmationUrl: "https://shop.example/callback",
  returnUrl: "https://shop.example/return",
  buyer: { name: "Test", surname: "Buyer", email: "private@example.com", phone: "5550000000" },
  address: { addressLine: "private-address", city: "Test" },
};
const paymentUrl = "https://paynet.example/payment?token=private-token";
const row = { xact_id: "xact-test", is_succeed: true, xact_date: "2026-09-15" };

const operations = [
  {
    name: "mailorder create",
    call: () => createPaynetMailOrder(mailorder),
    path: "/v1/mailorder/create",
    success: { payment_url: paymentUrl },
  },
  {
    name: "transaction check",
    call: () => checkPaynetTransaction({ referenceNo: "pn_test", xactId: "xact-test" }),
    path: "/v1/transaction/check",
    success: { code: 0, Data: [row] },
  },
];

function abortable(signal) {
  return new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}

describe("Paynet HTTP requests", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  describe.each(operations)("$name", operation => {
    it("preserves the request and successful response without logging payment tokens", async () => {
      fetch.mockResolvedValue(Response.json(operation.success));

      const result = await operation.call();

      expect(fetch).toHaveBeenCalledTimes(1);
      const [endpoint, options] = fetch.mock.calls[0];
      expect(endpoint).toBe(`https://paynet.example${operation.path}`);
      expect(options.method).toBe("POST");
      expect(options.headers.Authorization).toBe("Basic test-secret-never-log");
      expect(JSON.parse(options.body).reference_no).toBe("pn_test");
      expect(options.signal.aborted).toBe(false);
      if (operation.name === "mailorder create") {
        expect(JSON.parse(options.body)).toMatchObject({
          amount: "149.99", buyer_email: "private@example.com",
        });
        expect(result).toEqual({ paymentUrl, referanceNo: "pn_test", referenceNo: "pn_test" });
      } else {
        expect(JSON.parse(options.body).xact_id).toBe("xact-test");
        expect(result).toEqual({ row, rows: [row], raw: operation.success });
      }
      const logs = JSON.stringify(mocks.logger.info.mock.calls);
      expect(logs).not.toContain("private-token");
      expect(logs).not.toContain("private@example.com");
      expect(logs).not.toContain(mocks.config.secretKey);
      expect(vi.getTimerCount()).toBe(0);
    });

    it("records ECONNRESET and correlation fields without retrying or exposing raw errors", async () => {
      fetch.mockRejectedValue(new TypeError("private@example.com test-secret-never-log", {
        cause: Object.assign(new Error("private-address"), { code: "ECONNRESET" }),
      }));

      const error = await operation.call().catch(error => error);

      expect(error).toMatchObject({ status: 502, code: "PAYNET_NETWORK_ERROR" });
      expect(mocks.logger.error).toHaveBeenCalledWith(expect.objectContaining({
        referanceNo: "pn_test",
        endpoint: `https://paynet.example${operation.path}`,
        phase: "request",
        causeCode: "ECONNRESET",
        errorName: "TypeError",
        elapsedMs: 0,
      }), "paynet: API request failed");
      const output = JSON.stringify(mocks.logger.error.mock.calls) + error.message;
      for (const sensitive of ["private@example.com", "private-address", mocks.config.secretKey]) {
        expect(output).not.toContain(sensitive);
      }
      expect(error.cause).toBeUndefined();
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    });

    it("aborts an unanswered request after 30 seconds without retrying", async () => {
      fetch.mockImplementation((_, { signal }) => abortable(signal));
      const outcome = operation.call().catch(error => error);

      await vi.advanceTimersByTimeAsync(29_999);
      expect(fetch.mock.calls[0][1].signal.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);

      expect(await outcome).toMatchObject({ status: 504, code: "PAYNET_TIMEOUT" });
      expect(fetch.mock.calls[0][1].signal.aborted).toBe(true);
      expect(mocks.logger.error).toHaveBeenCalledWith(expect.objectContaining({
        phase: "request", elapsedMs: 30_000, timeoutMs: 30_000,
      }), "paynet: API request failed");
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    });

    it("keeps the original deadline while waiting for a slow response body", async () => {
      fetch.mockImplementation((_, { signal }) => new Promise(resolve => {
        setTimeout(() => resolve({
          status: 200,
          ok: true,
          text: () => abortable(signal),
        }), 20_000);
      }));
      const outcome = operation.call().catch(error => error);

      await vi.advanceTimersByTimeAsync(30_000);

      expect(await outcome).toMatchObject({ status: 504, code: "PAYNET_TIMEOUT" });
      expect(mocks.logger.error).toHaveBeenCalledWith(expect.objectContaining({
        phase: "read_body", status: 200, elapsedMs: 30_000,
      }), "paynet: API request failed");
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    });

    it("distinguishes a broken response body from invalid JSON", async () => {
      fetch.mockResolvedValue({
        status: 200,
        text: () => Promise.reject(new TypeError("terminated", {
          cause: Object.assign(new Error("socket closed"), { code: "UND_ERR_SOCKET" }),
        })),
      });

      await expect(operation.call()).rejects.toMatchObject({
        status: 502, code: "PAYNET_NETWORK_ERROR",
      });
      expect(mocks.logger.error).toHaveBeenCalledWith(expect.objectContaining({
        phase: "read_body", status: 200, causeCode: "UND_ERR_SOCKET",
      }), "paynet: API request failed");
      expect(vi.getTimerCount()).toBe(0);
    });

    it("reports malformed JSON without logging or returning the provider body", async () => {
      fetch.mockResolvedValue(new Response("<html>private-token test-secret-never-log</html>", {
        status: 502,
      }));

      const error = await operation.call().catch(error => error);

      expect(error).toMatchObject({ status: 502, code: "PAYNET_INVALID_RESPONSE" });
      expect(mocks.logger.error).toHaveBeenCalledWith(expect.objectContaining({
        phase: "parse_json", status: 502,
      }), "paynet: API request failed");
      const output = JSON.stringify(mocks.logger.error.mock.calls) + error.message;
      expect(output).not.toContain("private-token");
      expect(output).not.toContain(mocks.config.secretKey);
      expect(vi.getTimerCount()).toBe(0);
    });

    it("rejects on an HTTP API rejection and clears the deadline", async () => {
      fetch.mockResolvedValue(Response.json({ message: "Provider rejected request" }, { status: 400 }));

      await expect(operation.call()).rejects.toThrow();

      expect(fetch).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  it("gives an HTTP error with a JSON body its own code, not a business rejection", async () => {
    fetch.mockResolvedValue(Response.json({ code: 99, message: "Internal" }, { status: 500 }));
    await expect(checkPaynetTransaction({ referenceNo: "pn_test" })).rejects.toMatchObject({
      code: "PAYNET_HTTP_ERROR", httpStatus: 500,
    });
    fetch.mockResolvedValue(Response.json({ code: 99, message: "Slow down" }, { status: 429 }));
    await expect(checkPaynetTransaction({ referenceNo: "pn_test" })).rejects.toMatchObject({
      code: "PAYNET_HTTP_ERROR", httpStatus: 429,
    });
  });

  it("marks HTTP 200 with a non-zero code as a check rejection and keeps the provider code", async () => {
    fetch.mockResolvedValue(Response.json({ code: 5, message: "Not found" }));
    await expect(checkPaynetTransaction({ referenceNo: "pn_test" })).rejects.toMatchObject({
      code: "PAYNET_CHECK_REJECTED",
      providerCode: 5,
    });
    fetch.mockResolvedValue(Response.json({ code: "12", message: "nodata" }));
    await expect(checkPaynetTransaction({ referenceNo: "pn_test" })).rejects.toMatchObject({
      code: "PAYNET_CHECK_REJECTED",
      providerCode: 12,
    });
    fetch.mockResolvedValue(Response.json({ message: "no code" }));
    await expect(checkPaynetTransaction({ referenceNo: "pn_test" })).rejects.toMatchObject({
      code: "PAYNET_CHECK_REJECTED",
      providerCode: null,
    });
  });

  it("reports Paynet's 404 'İşlem bulunamadı' (result_code 12) as a no-data rejection", async () => {
    fetch.mockResolvedValue(
      Response.json({ type: "api_error", code: 404, result_code: 12, message: "İşlem bulunamadı" }, { status: 404 })
    );
    await expect(checkPaynetTransaction({ referenceNo: "pn_test" })).rejects.toMatchObject({
      code: "PAYNET_CHECK_REJECTED",
      providerCode: 12,
      httpStatus: 404,
    });
    fetch.mockResolvedValue(Response.json({ type: "api_error", code: 404 }, { status: 404 }));
    await expect(checkPaynetTransaction({ referenceNo: "pn_test" })).rejects.toMatchObject({
      code: "PAYNET_HTTP_ERROR",
      httpStatus: 404,
    });
  });

  it("reads rows for code 100 (oldsuccessful) like code 0", async () => {
    fetch.mockResolvedValue(Response.json({ code: 100, Data: [row] }));
    await expect(checkPaynetTransaction({ referenceNo: "pn_test" })).resolves.toMatchObject({ row });
  });

  it("classifies only unsuccessful and nodata as not paid", () => {
    expect(isPaynetNotPaidCode(1)).toBe(true);
    expect(isPaynetNotPaidCode(12)).toBe(true);
    for (const code of [0, 7, 8, 10, 11, 100, 5, null, NaN]) {
      expect(isPaynetNotPaidCode(code)).toBe(false);
    }
  });

  it("does not turn an API business rejection into a successful transaction", async () => {
    fetch.mockResolvedValue(Response.json({ code: 5, message: "Not found", Data: [row] }));
    await expect(checkPaynetTransaction({ referenceNo: "pn_test" })).rejects.toThrow("Not found");
  });

  it("still selects the requested transaction from multiple rows", async () => {
    const newer = { ...row, xact_id: "newer", xact_date: "2026-09-16" };
    fetch.mockResolvedValue(Response.json({ code: 0, Data: [row, newer] }));
    await expect(checkPaynetTransaction({ xactId: "xact-test" })).resolves.toMatchObject({ row });
  });

  it("does not expose a provider body when the payment URL is missing", async () => {
    fetch.mockResolvedValue(Response.json({ buyer_email: "private@example.com" }));
    const error = await createPaynetMailOrder(mailorder).catch(error => error);
    expect(error.message).toBe("Paynet ödeme sayfası URL'si alınamadı.");
    expect(error.message).not.toContain("private@example.com");
  });

  it("rejects a mailorder answer with an error code even when it carries a URL", async () => {
    fetch.mockResolvedValue(Response.json({ code: 7, message: "unauthorized", url: "https://pay.example/x" }));
    await expect(createPaynetMailOrder(mailorder)).rejects.toMatchObject({ code: "PAYNET_REJECTED", status: 502 });
    fetch.mockResolvedValue(Response.json({ code: 0, url: "https://pay.example/x" }));
    await expect(createPaynetMailOrder(mailorder)).resolves.toMatchObject({ paymentUrl: "https://pay.example/x" });
  });

  it("turns a mailorder rejection into a controlled 502 without the provider text", async () => {
    fetch.mockResolvedValue(
      Response.json({ message: "agent 123 secret sck_xxx invalid" }, { status: 400 })
    );
    const error = await createPaynetMailOrder(mailorder).catch(error => error);
    expect(error.status).toBe(502);
    expect(error.code).toBe("PAYNET_REJECTED");
    expect(error.message).not.toContain("sck_xxx");
  });

  it("returns a controlled 502 when the payment URL is missing", async () => {
    fetch.mockResolvedValue(Response.json({ code: 0 }));
    const error = await createPaynetMailOrder(mailorder).catch(error => error);
    expect(error.status).toBe(502);
    expect(error.code).toBe("PAYNET_NO_PAYMENT_URL");
  });
});
