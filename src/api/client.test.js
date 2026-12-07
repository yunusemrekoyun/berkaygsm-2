import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ApiError,
  GENERIC_ERROR_MESSAGE,
  NETWORK_ERROR_MESSAGE,
  buildApiError,
  getApiErrorMessage,
  http,
} from "./client.js";

describe("api client errors", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps the server message for 4xx (message stays JSON for existing screens)", () => {
    const error = buildApiError(400, JSON.stringify({ message: "Kupon geçersiz", code: "BAD" }));
    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(400);
    expect(error.code).toBe("BAD");
    expect(getApiErrorMessage(error)).toBe("Kupon geçersiz");
    expect(JSON.parse(error.message)).toMatchObject({ message: "Kupon geçersiz", code: "BAD" });
  });

  it("uses a friendly fallback for non-JSON 4xx bodies", () => {
    expect(getApiErrorMessage(buildApiError(413, "<html>413</html>"))).toBe(
      "İstek içeriği çok büyük."
    );
  });

  it("shows a generic message with the error id for 5xx", () => {
    const sanitized = buildApiError(
      500,
      JSON.stringify({ message: "Beklenmeyen bir hata oluştu.", errorId: "ab12cd34" })
    );
    expect(sanitized.errorId).toBe("ab12cd34");
    expect(getApiErrorMessage(sanitized)).toBe(
      "Beklenmeyen bir hata oluştu. (Hata kodu: ab12cd34)"
    );
    expect(JSON.parse(sanitized.message).message).toContain("ab12cd34");

    const raw = buildApiError(500, JSON.stringify({ message: "ClientSession must be from..." }));
    expect(getApiErrorMessage(raw)).toBe(GENERIC_ERROR_MESSAGE);

    const proxy = buildApiError(502, "<html>Bad Gateway</html>");
    expect(getApiErrorMessage(proxy)).toBe(GENERIC_ERROR_MESSAGE);
  });

  it("turns network failures into a friendly ApiError", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    const error = await http("/products").catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(0);
    expect(getApiErrorMessage(error)).toBe(NETWORK_ERROR_MESSAGE);
  });

  it("throws ApiError from http() for failed responses", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ message: "Bulunamadı" }), {
          status: 404,
          headers: { "content-type": "application/json" },
        })
      )
    );
    const error = await http("/products/x").catch((e) => e);
    expect(error.status).toBe(404);
    expect(JSON.parse(error.message).message).toBe("Bulunamadı");
  });

  it("extracts messages from legacy errors", () => {
    expect(getApiErrorMessage(new Error('{"message":"Eski"}'))).toBe("Eski");
    expect(getApiErrorMessage(new Error("düz"))).toBe("düz");
    expect(getApiErrorMessage(null)).toBe(GENERIC_ERROR_MESSAGE);
  });
});
