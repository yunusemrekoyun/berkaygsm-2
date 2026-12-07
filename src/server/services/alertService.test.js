import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  formatAlertText,
  isAlertingEnabled,
  notifyAlert,
  notifyIntegrationFailure,
  recordAlertBurst,
  resetAlertState,
} from "./alertService.js";
import { buildAlertEmail } from "./mail/alert.js";

const env = { ALERT_EMAIL: "dev@example.com", ALERT_MAX_PER_HOUR: "3" };
const telegramEnv = { TELEGRAM_BOT_TOKEN: "token", TELEGRAM_CHAT_ID: "42" };

function deps(overrides = {}) {
  return {
    env,
    fetchImpl: vi.fn().mockResolvedValue({ ok: true }),
    sendEmailImpl: vi.fn().mockResolvedValue({ ok: true }),
    mailConfigured: true,
    ...overrides,
  };
}

describe("alertService", () => {
  beforeEach(() => resetAlertState());

  it("is a no-op without ALERT_EMAIL or telegram", async () => {
    const d = deps({ env: {} });
    expect(isAlertingEnabled({})).toBe(false);
    await expect(notifyAlert({ title: "x" }, d)).resolves.toBe(false);
    expect(d.sendEmailImpl).not.toHaveBeenCalled();
    expect(d.fetchImpl).not.toHaveBeenCalled();
  });

  it("mails ALERT_EMAIL and dedupes the same key for 10 minutes", async () => {
    const d = deps();
    const now = 1_000_000;
    await expect(notifyAlert({ title: "API 500", dedupeKey: "k" }, { ...d, now })).resolves.toBe(true);
    await expect(
      notifyAlert({ title: "API 500", dedupeKey: "k" }, { ...d, now: now + 60_000 })
    ).resolves.toBe(false);
    await expect(
      notifyAlert({ title: "API 500", dedupeKey: "k" }, { ...d, now: now + 11 * 60_000 })
    ).resolves.toBe(true);
    expect(d.sendEmailImpl).toHaveBeenCalledTimes(2);
    const mail = d.sendEmailImpl.mock.calls[0][0];
    expect(mail.to).toBe("dev@example.com");
    expect(mail.subject).toBe("[HATA] CepLife: API 500");
    expect(d.sendEmailImpl.mock.calls[1][0].text).toMatch(/1 benzer uyarı bastırıldı/);
    // Telegram is not configured: never called.
    expect(d.fetchImpl).not.toHaveBeenCalled();
  });

  it("does not try e-mail when SMTP is not configured", async () => {
    const d = deps({ mailConfigured: false });
    await expect(notifyAlert({ title: "t" }, d)).resolves.toBe(false);
    expect(d.sendEmailImpl).not.toHaveBeenCalled();
  });

  it("also sends to telegram when configured", async () => {
    const d = deps({ env: { ...env, ...telegramEnv } });
    await expect(notifyAlert({ title: "t" }, d)).resolves.toBe(true);
    const [url, init] = d.fetchImpl.mock.calls[0];
    expect(url).toBe("https://api.telegram.org/bottoken/sendMessage");
    expect(JSON.parse(init.body)).toMatchObject({ chat_id: "42" });
    expect(d.sendEmailImpl).toHaveBeenCalledTimes(1);
  });

  it("caps the number of alerts per hour", async () => {
    const d = deps();
    const results = [];
    for (let i = 0; i < 5; i += 1) {
      results.push(await notifyAlert({ title: "t", dedupeKey: `k${i}` }, { ...d, now: 5000 + i }));
    }
    expect(results).toEqual([true, true, true, false, false]);
  });

  it("never throws when every transport fails", async () => {
    const d = deps({
      env: { ...env, ...telegramEnv },
      fetchImpl: vi.fn().mockRejectedValue(new Error("network down")),
      sendEmailImpl: vi.fn().mockRejectedValue(new Error("smtp down")),
    });
    await expect(notifyAlert({ title: "t" }, d)).resolves.toBe(false);
    const d2 = deps({ sendEmailImpl: vi.fn().mockResolvedValue({ ok: false }) });
    await expect(notifyAlert({ title: "t2" }, d2)).resolves.toBe(false);
  });

  it("detects bursts within a window", () => {
    const opts = { threshold: 3, windowMs: 1000 };
    expect(recordAlertBurst("db", { ...opts, now: 0 })).toBe(false);
    expect(recordAlertBurst("db", { ...opts, now: 100 })).toBe(false);
    // First event fell out of the window.
    expect(recordAlertBurst("db", { ...opts, now: 1050 })).toBe(false);
    expect(recordAlertBurst("db", { ...opts, now: 1060 })).toBe(true);
    // Starts over after firing.
    expect(recordAlertBurst("db", { ...opts, now: 1070 })).toBe(false);
  });

  it("builds an integration alert with a stable dedupe key", async () => {
    const d = deps();
    const input = { service: "MNG Kargo", action: "gönderi oluşturma", error: new Error("timeout"), context: { orderNumber: "CL1" } };
    await expect(notifyIntegrationFailure(input, d)).resolves.toBe(true);
    // Same service+action is deduped.
    await expect(notifyIntegrationFailure(input, d)).resolves.toBe(false);
    const mail = d.sendEmailImpl.mock.calls[0][0];
    expect(mail.subject).toBe("[HATA] CepLife: MNG Kargo hatası: gönderi oluşturma");
    expect(mail.text).toContain("CL1");
    expect(mail.text).toContain("timeout");
  });

  it("formats telegram text and the alert e-mail", () => {
    const text = formatAlertText({ level: "error", title: "T", details: { a: 1 }, environment: "staging" });
    expect(text).toContain("[HATA] [staging] CepLife");
    expect(text).toContain('"a": 1');
    expect(formatAlertText({ title: "x".repeat(5000) }).length).toBeLessThanOrEqual(3501);

    const mail = buildAlertEmail({ level: "critical", title: "DB <down>", details: "x<y" });
    expect(mail.subject).toBe("[KRİTİK] CepLife: DB <down>");
    expect(mail.html).toContain("DB &lt;down&gt;");
    expect(mail.html).toContain("x&lt;y");
    expect(mail.html).not.toContain("Berkay");
  });
});
