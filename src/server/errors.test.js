import { describe, expect, it } from "vitest";
import {
  AppError,
  GENERIC_SERVER_ERROR_MESSAGE,
  buildErrorPayload,
  createErrorId,
  resolveErrorStatus,
  sanitizeServerPayload,
  serviceUnavailable,
  shouldSanitizeServerMessage,
} from "./errors.js";

describe("errors", () => {
  it("creates short hex error ids", () => {
    expect(createErrorId()).toMatch(/^[0-9a-f]{8}$/);
  });

  it("resolves status from error.status/statusCode and defaults to 500", () => {
    expect(resolveErrorStatus({ status: 404 })).toBe(404);
    expect(resolveErrorStatus({ statusCode: 422 })).toBe(422);
    expect(resolveErrorStatus(new Error("x"))).toBe(500);
    expect(resolveErrorStatus({ status: 200 })).toBe(500);
  });

  it("keeps intentional 4xx messages", () => {
    const error = new AppError(400, "Geçersiz kupon", { code: "BAD_COUPON" });
    expect(buildErrorPayload(error, 400, null)).toEqual({
      message: "Geçersiz kupon",
      code: "BAD_COUPON",
    });
  });

  it("hides raw 500 messages and attaches the error id", () => {
    const error = new Error("ClientSession must be from the same MongoClient");
    expect(buildErrorPayload(error, 500, "abcd1234")).toEqual({
      message: GENERIC_SERVER_ERROR_MESSAGE,
      errorId: "abcd1234",
    });
  });

  it("shows an AppError publicMessage for 5xx", () => {
    const error = new AppError(500, "internal detail", { publicMessage: "Ödeme başlatılamadı" });
    expect(shouldSanitizeServerMessage(500, error)).toBe(false);
    expect(buildErrorPayload(error, 500, "id1").message).toBe("Ödeme başlatılamadı");
    expect(buildErrorPayload(serviceUnavailable(), 503, "id2").message).toMatch(/geçici/);
  });

  it("sanitizes controller 500 payloads but keeps curated 503 payloads", () => {
    const leaked = sanitizeServerPayload({ message: "E11000 duplicate key", stack: "..." }, 500, "e1");
    expect(leaked.payload).toEqual({ message: GENERIC_SERVER_ERROR_MESSAGE, errorId: "e1" });
    expect(leaked.originalMessage).toBe("E11000 duplicate key");

    const curated = sanitizeServerPayload(
      { message: "Medya taşıma süreci", code: "MEDIA_MIGRATION_FREEZE" },
      503,
      "e2"
    );
    expect(curated.payload).toEqual({
      message: "Medya taşıma süreci",
      code: "MEDIA_MIGRATION_FREEZE",
      errorId: "e2",
    });

    const ok = { message: "fine" };
    expect(sanitizeServerPayload(ok, 400, "x").payload).toBe(ok);
  });
});
