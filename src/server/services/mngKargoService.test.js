import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const notifyAlert = vi.fn(async () => true);
vi.mock("./alertService.js", () => ({ notifyAlert }));

const {
  MNG_TEST_BASE_URL,
  MngConfigError,
  buildTrackingUrl,
  createShipment,
  fetchShipmentStatus,
  fetchStatusChangedShipments,
  getMngConfig,
  isMngAccessDenied,
  normalizeShipmentRecord,
  parseCreateOrderResponse,
  resetMngTokenCache,
  resolveRecipientPhone,
  statusChangedWindows,
  summarizeErrorText,
} = await import("./mngKargoService.js");

const CREDS = {
  MNG_CLIENT_ID: "id",
  MNG_CLIENT_SECRET: "secret",
  MNG_CUSTOMER_NUMBER: "123",
  MNG_PASSWORD: "pw",
};

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
  };
}

describe("MNG configuration", () => {
  it("uses the test API outside production when no base URL is set", () => {
    const config = getMngConfig({ ...CREDS, NODE_ENV: "development" });
    expect(config.configured).toBe(true);
    expect(config.baseUrl).toBe(MNG_TEST_BASE_URL);
  });

  it("refuses the test API in production when the base URL is missing", () => {
    const config = getMngConfig({ ...CREDS, NODE_ENV: "production" });
    expect(config.configured).toBe(false);
    expect(config.error).toContain("MNG_API_BASE_URL");
  });

  it("is configured in production with an explicit base URL", () => {
    const config = getMngConfig({
      ...CREDS,
      NODE_ENV: "production",
      MNG_API_BASE_URL: "https://apizone.mngkargo.com.tr/mngapi/api/",
    });
    expect(config.configured).toBe(true);
    expect(config.baseUrl).toBe("https://apizone.mngkargo.com.tr/mngapi/api");
  });

  it("builds tracking links only from MNG's URL or a configured template", () => {
    expect(buildTrackingUrl({ barcode: "X1", trackingUrl: "https://t/1" }, {})).toBe("https://t/1");
    expect(buildTrackingUrl({ barcode: "X1" }, {})).toBeNull();
    expect(
      buildTrackingUrl({ barcode: "X 1" }, { MNG_TRACKING_URL_TEMPLATE: "https://t/?no={barcode}" })
    ).toBe("https://t/?no=X%201");
  });

  it("shortens HTML error bodies", () => {
    expect(summarizeErrorText("<html><body>  Hata\n oldu </body></html>")).toBe("Hata oldu");
    expect(summarizeErrorText("x".repeat(1000))).toHaveLength(300);
  });
});

describe("MNG API calls", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    resetMngTokenCache();
    fetchMock.mockReset();
    notifyAlert.mockClear();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("does not call MNG and raises an alert when production has no base URL", async () => {
    await expect(
      createShipment({ orderNumber: "AYY-1" }, { env: { ...CREDS, NODE_ENV: "production" } })
    ).rejects.toBeInstanceOf(MngConfigError);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(notifyAlert).toHaveBeenCalledWith(
      expect.objectContaining({ dedupeKey: "mng:config", dedupeWindowMs: 6 * 60 * 60 * 1000 })
    );
  });

  it("creates a shipment without logging the raw response to the console", async () => {
    const consoleLog = vi.spyOn(console, "log").mockImplementation(() => {});
    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, { jwt: "tok" }))
      .mockResolvedValueOnce(
        jsonResponse(200, [{ orderInvoiceId: "175", referenceId: "AYY-1" }])
      );

    const result = await createShipment(
      { orderNumber: "ayy-1", address: { fullName: "Ali", phone: "05321234567" } },
      { env: { ...CREDS, MNG_API_BASE_URL: "https://mng.example/api" } }
    );

    expect(result).toMatchObject({ shipmentId: "175", referenceId: "AYY-1" });
    expect(fetchMock.mock.calls[1][0]).toBe("https://mng.example/api/standardcmdapi/createOrder");
    const body = JSON.parse(fetchMock.mock.calls[1][1].body);
    expect(body.order.referenceId).toBe("AYY-1");
    expect(body.recipient.mobilePhoneNumber).toBe("5321234567");
    expect(consoleLog).not.toHaveBeenCalled();
    consoleLog.mockRestore();
  });

  it("puts a short MNG error into the thrown message", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, { jwt: "tok" }))
      .mockResolvedValueOnce(jsonResponse(400, "<p>İlçe bulunamadı</p>"));
    await expect(
      createShipment({ orderNumber: "AYY-2" }, { env: { ...CREDS, NODE_ENV: "test" } })
    ).rejects.toThrow("MNG kargo oluşturulamadı (400): İlçe bulunamadı");
  });

  it("queries one shipment by reference and returns null for unknown ones", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, { jwt: "tok" }))
      .mockResolvedValueOnce(jsonResponse(200, [{ shipment: { referenceId: "AYY-3" } }]))
      .mockResolvedValueOnce(jsonResponse(404, ""));
    const env = { ...CREDS, NODE_ENV: "test" };

    await expect(fetchShipmentStatus("ayy-3", { env })).resolves.toEqual({
      shipment: { referenceId: "AYY-3" },
    });
    expect(fetchMock.mock.calls[1][0]).toBe(
      `${MNG_TEST_BASE_URL}/standardqueryapi/getshipmentstatus/AYY-3`
    );
    await expect(fetchShipmentStatus("AYY-4", { env })).resolves.toBeNull();
    // token reused
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("marks a refused status query as access denied", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, { jwt: "tok" }))
      .mockResolvedValueOnce(jsonResponse(401, "not subscribed"));
    const error = await fetchShipmentStatus("AYY-5", {
      env: { ...CREDS, NODE_ENV: "test" },
    }).catch((e) => e);
    expect(error.status).toBe(401);
    expect(isMngAccessDenied(error)).toBe(true);
    expect(isMngAccessDenied(new Error("x"))).toBe(false);
  });

  it("queries the bulk status-changed endpoint and treats 404 as empty", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, { jwt: "tok" }))
      .mockResolvedValueOnce(jsonResponse(200, [{ referenceId: "AYY-6" }]))
      .mockResolvedValueOnce(jsonResponse(404, ""));
    const env = { ...CREDS, NODE_ENV: "test" };
    const window = { statusDate: "20261208", statusDateTime: "20261208000000" };
    await expect(fetchStatusChangedShipments(window, { env })).resolves.toEqual([
      { referenceId: "AYY-6" },
    ]);
    expect(fetchMock.mock.calls[1][0]).toBe(
      `${MNG_TEST_BASE_URL}/bulkqueryapi/getStatusChangedShipments/20261208/20261208000000`
    );
    await expect(fetchStatusChangedShipments(window, { env })).resolves.toEqual([]);
  });
});

describe("statusChangedWindows", () => {
  it("builds one window per Turkish day, the first from the start time", () => {
    const windows = statusChangedWindows(
      new Date("2026-12-06T20:30:00Z"), // 23:30 in Turkey
      new Date("2026-12-08T09:00:00Z")
    );
    expect(windows).toEqual([
      { statusDate: "20261206", statusDateTime: "20261206233000" },
      { statusDate: "20261207", statusDateTime: "20261207000000" },
      { statusDate: "20261208", statusDateTime: "20261208000000" },
    ]);
  });
});

describe("mngKargoService", () => {
  it("parses createOrder array responses and extracts shipmentId", () => {
    const parsed = parseCreateOrderResponse(
      [
        {
          orderInvoiceId: "1750706903",
          orderInvoiceDetailId: "883755048",
          shipperBranchCode: "04300100",
          referenceId: "AYY-20260415-81CO",
        },
      ],
      "AYY-20260415-81CO"
    );

    expect(parsed).toMatchObject({
      shipmentId: "1750706903",
      referenceId: "AYY-20260415-81CO",
      orderInvoiceId: "1750706903",
      orderInvoiceDetailId: "883755048",
      shipperBranchCode: "04300100",
    });
  });

  it("parses createOrder object responses as a fallback", () => {
    const parsed = parseCreateOrderResponse(
      {
        orderInvoiceDetailId: "883755048",
      },
      "AYY-20260415-81CO"
    );

    expect(parsed).toMatchObject({
      shipmentId: "883755048",
      referenceId: "AYY-20260415-81CO",
      orderInvoiceId: null,
      orderInvoiceDetailId: "883755048",
    });
  });

  it("normalizes nested shipment sync payloads without inventing a tracking url", () => {
    const normalized = normalizeShipmentRecord({
      shipment: {
        referenceId: "AYY-20260415-81CO",
        shipmentStatusCode: 3,
        shipmentNumber: "MNG123456",
      },
    });

    expect(normalized).toMatchObject({
      referenceId: "AYY-20260415-81CO",
      statusCode: 3,
      barcode: "MNG123456",
      trackingUrl: null,
      shipmentId: "MNG123456",
    });
  });

  it("normalizes root-level sync payloads", () => {
    const normalized = normalizeShipmentRecord({
      referenceId: "AYY-20260415-81CO",
      trackingUrl: "https://mng.example/track/123",
      shipmentId: "MNG123456",
      shipmentStatusCode: 5,
    });

    expect(normalized).toMatchObject({
      referenceId: "AYY-20260415-81CO",
      shipmentId: "MNG123456",
      barcode: null,
      trackingUrl: "https://mng.example/track/123",
      statusCode: 5,
    });
  });

  it("ignores our own order number as a tracking number and reads isDelivered", () => {
    const normalized = normalizeShipmentRecord({
      referenceId: "AYY-1",
      barcode: "ayy-1",
      isDelivered: 1,
      shipment: { shipmentNumber: "MNG999" },
    });
    expect(normalized.barcode).toBe("MNG999");
    expect(normalized.isDelivered).toBe(true);

    expect(normalizeShipmentRecord({ referenceId: "AYY-1", barcode: "AYY-1" }).barcode).toBeNull();
  });

  describe("resolveRecipientPhone", () => {
    it("strips the +90 prefix instead of truncating the number", () => {
      expect(resolveRecipientPhone({ address: { phone: "+905321234567" } })).toBe("5321234567");
      expect(resolveRecipientPhone({ address: { phone: "+90 532 123 45 67" } })).toBe("5321234567");
      expect(resolveRecipientPhone({ address: { phone: "905321234567" } })).toBe("5321234567");
      expect(resolveRecipientPhone({ address: { phone: "05321234567" } })).toBe("5321234567");
    });

    it("prefers a mobile number and falls back to the customer phone", () => {
      expect(
        resolveRecipientPhone({
          address: { phone: "0212 123 45 67" },
          customer: { phone: "+905551112233" },
        })
      ).toBe("5551112233");
      expect(resolveRecipientPhone({ address: { phone: "" }, customer: { phone: "+905551112233" } })).toBe(
        "5551112233"
      );
    });

    it("accepts a landline when no mobile exists and returns empty for garbage", () => {
      expect(resolveRecipientPhone({ address: { phone: "0212 123 45 67" } })).toBe("2121234567");
      expect(resolveRecipientPhone({ address: { phone: "12" } })).toBe("");
      expect(resolveRecipientPhone({})).toBe("");
    });
  });
});
