import { afterEach, describe, expect, it, vi } from "vitest";

const logged = [];
vi.mock("../utils/logger.js", () => {
  const capture = (level) => (...args) => logged.push({ level, args });
  return { logger: { info: capture("info"), warn: capture("warn"), error: capture("error") } };
});

const { maskPhone, sendSms } = await import("./smsService.js");

afterEach(() => {
  logged.length = 0;
  delete process.env.SMS_SYSTEM;
});

describe("SMS logging", () => {
  it("masks phone numbers to the last four digits", () => {
    expect(maskPhone("+90 532 123 45 67")).toBe("***4567");
    expect(maskPhone("")).toBe("");
  });

  it("never logs a full phone number", async () => {
    process.env.SMS_SYSTEM = "active";
    await sendSms("05321234567", "test");
    const text = JSON.stringify(logged);
    expect(text).not.toContain("5321234567");
  });

  it("does nothing while SMS is disabled", async () => {
    expect(await sendSms("05321234567", "test")).toEqual({ ok: false, error: "SMS sistemi devre dışı" });
    expect(logged).toEqual([]);
  });
});
