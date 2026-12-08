import { afterEach, describe, expect, it, vi } from "vitest";
import { assertPaynetConfigured, PAYNET_UNAVAILABLE_MESSAGE } from "./paynet.js";

afterEach(() => vi.unstubAllEnvs());

describe("assertPaynetConfigured", () => {
  it("keeps env variable names out of the customer-facing message", () => {
    vi.stubEnv("PAYNET_SECRET_KEY", "sk_test");
    vi.stubEnv("PAYNET_CALLBACK_BASE_URL", "http://shop.test");
    let error = null;
    try {
      assertPaynetConfigured();
    } catch (err) {
      error = err;
    }
    expect(error?.status).toBe(503);
    expect(error.message).toContain("PAYNET_CALLBACK_BASE_URL");
    expect(error.publicMessage).toBe(PAYNET_UNAVAILABLE_MESSAGE);
    expect(error.publicMessage).not.toMatch(/PAYNET_/);
  });
});
