import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  formatAlertText,
  isAlertingEnabled,
  notifyAlert,
  resetAlertState,
} from "./alertService.js";

const env = { TELEGRAM_BOT_TOKEN: "token", TELEGRAM_CHAT_ID: "42", ALERT_MAX_PER_HOUR: "3" };

describe("alertService", () => {
  beforeEach(() => resetAlertState());

  it("is a no-op without telegram configuration", async () => {
    const fetchImpl = vi.fn();
    expect(isAlertingEnabled({})).toBe(false);
    await expect(notifyAlert({ title: "x" }, { env: {}, fetchImpl })).resolves.toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("sends to telegram and dedupes the same key for 10 minutes", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true });
    const now = 1_000_000;
    await expect(
      notifyAlert({ title: "API 500", dedupeKey: "k" }, { env, fetchImpl, now })
    ).resolves.toBe(true);
    await expect(
      notifyAlert({ title: "API 500", dedupeKey: "k" }, { env, fetchImpl, now: now + 60_000 })
    ).resolves.toBe(false);
    await expect(
      notifyAlert({ title: "API 500", dedupeKey: "k" }, { env, fetchImpl, now: now + 11 * 60_000 })
    ).resolves.toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("https://api.telegram.org/bottoken/sendMessage");
    expect(JSON.parse(init.body)).toMatchObject({ chat_id: "42" });
    expect(init.signal).toBeDefined();
    expect(JSON.parse(fetchImpl.mock.calls[1][1].body).text).toMatch(/1 benzer uyarı bastırıldı/);
  });

  it("caps the number of alerts per hour", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true });
    const results = [];
    for (let i = 0; i < 5; i += 1) {
      results.push(
        await notifyAlert({ title: "t", dedupeKey: `k${i}` }, { env, fetchImpl, now: 5000 + i })
      );
    }
    expect(results).toEqual([true, true, true, false, false]);
  });

  it("never throws when telegram fails", async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error("network down"));
    await expect(notifyAlert({ title: "t" }, { env, fetchImpl })).resolves.toBe(false);
    const rejected = vi.fn().mockResolvedValue({ ok: false, status: 400 });
    await expect(notifyAlert({ title: "t2" }, { env, fetchImpl: rejected })).resolves.toBe(false);
  });

  it("formats and truncates messages", () => {
    const text = formatAlertText({
      level: "error",
      title: "T",
      details: { a: 1 },
      environment: "production",
    });
    expect(text).toContain("[HATA] [production] CepLife");
    expect(text).toContain('"a": 1');
    expect(formatAlertText({ title: "x".repeat(5000) }).length).toBeLessThanOrEqual(3501);
  });
});
