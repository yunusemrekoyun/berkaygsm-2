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

  it("keeps a longer dedupe window for keys that ask for one", async () => {
    const d = deps({ env: { ...env, ALERT_MAX_PER_HOUR: "100" } });
    const sixHours = 6 * 60 * 60_000;
    const send = (now) =>
      notifyAlert({ title: "MNG", dedupeKey: "mng", dedupeWindowMs: sixHours }, { ...d, now });
    const results = [];
    // A day-long outage, retried every 30 minutes.
    for (let i = 0; i < 48; i += 1) results.push(await send(1_000_000 + i * 30 * 60_000));
    expect(results.filter(Boolean)).toHaveLength(4);
    // Other keys still use the 10-minute window, unaffected by the long one.
    await expect(notifyAlert({ title: "x", dedupeKey: "other" }, { ...d, now: 2_000_000 })).resolves.toBe(true);
    await expect(
      notifyAlert({ title: "x", dedupeKey: "other" }, { ...d, now: 2_000_000 + 11 * 60_000 })
    ).resolves.toBe(true);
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

  it("caps alert e-mails per hour separately and reports skipped ones later", async () => {
    const d = deps({ env: { ...env, ALERT_MAX_PER_HOUR: "100", ALERT_EMAIL_MAX_PER_HOUR: "2" } });
    const results = [];
    for (let i = 0; i < 4; i += 1) {
      results.push(await notifyAlert({ title: "t", dedupeKey: `e${i}` }, { ...d, now: 10_000 + i }));
    }
    expect(results).toEqual([true, true, false, false]);
    expect(d.sendEmailImpl).toHaveBeenCalledTimes(2);

    // An hour later the budget is free again and the skipped alerts are counted.
    await expect(
      notifyAlert({ title: "t", dedupeKey: "e-late" }, { ...d, now: 10_000 + 61 * 60_000 })
    ).resolves.toBe(true);
    expect(d.sendEmailImpl.mock.calls[2][0].text).toMatch(/2 benzer uyarı bastırıldı/);
  });

  it("caps alert e-mails per day while telegram keeps working", async () => {
    const d = deps({
      env: {
        ...env,
        ...telegramEnv,
        ALERT_MAX_PER_HOUR: "100",
        ALERT_EMAIL_MAX_PER_HOUR: "100",
        ALERT_EMAIL_MAX_PER_DAY: "3",
      },
    });
    // One alert every 2 hours: never hits the hourly cap, only the daily one.
    for (let i = 0; i < 5; i += 1) {
      await notifyAlert({ title: "t", dedupeKey: `d${i}` }, { ...d, now: 1_000_000 + i * 2 * 3_600_000 });
    }
    expect(d.sendEmailImpl).toHaveBeenCalledTimes(3);
    expect(d.fetchImpl).toHaveBeenCalledTimes(5);

    // 24h after the first mail one slot frees up.
    await notifyAlert({ title: "t", dedupeKey: "d-next" }, { ...d, now: 1_000_000 + 24 * 3_600_000 + 1 });
    expect(d.sendEmailImpl).toHaveBeenCalledTimes(4);
  });

  it("still mails critical alerts after ordinary alerts used up the e-mail budget", async () => {
    const d = deps({
      env: { ...env, ALERT_MAX_PER_HOUR: "100", ALERT_EMAIL_MAX_PER_HOUR: "2", ALERT_EMAIL_MAX_PER_DAY: "2" },
    });
    await notifyAlert({ title: "a", dedupeKey: "n1" }, { ...d, now: 20_000 });
    await notifyAlert({ title: "b", dedupeKey: "n2" }, { ...d, now: 20_001 });
    await expect(notifyAlert({ title: "c", dedupeKey: "n3" }, { ...d, now: 20_002 })).resolves.toBe(false);
    await expect(
      notifyAlert({ level: "critical", title: "pay", dedupeKey: "c1" }, { ...d, now: 20_003 })
    ).resolves.toBe(true);
    expect(d.sendEmailImpl).toHaveBeenCalledTimes(3);
  });

  it("caps critical alert e-mails with their own daily budget", async () => {
    const d = deps({
      env: { ...env, ALERT_MAX_PER_HOUR: "100", ALERT_CRITICAL_EMAIL_MAX_PER_DAY: "2" },
    });
    for (let i = 0; i < 3; i += 1) {
      await notifyAlert({ level: "critical", title: "x", dedupeKey: `cc${i}` }, { ...d, now: 30_000 + i });
    }
    expect(d.sendEmailImpl).toHaveBeenCalledTimes(2);
    // Ordinary alerts still have their own budget.
    await expect(notifyAlert({ title: "y", dedupeKey: "o1" }, { ...d, now: 30_010 })).resolves.toBe(true);
  });

  it("uses default e-mail caps of 6 per hour", async () => {
    const d = deps({ env: { ALERT_EMAIL: "dev@example.com" } });
    for (let i = 0; i < 10; i += 1) {
      await notifyAlert({ title: "t", dedupeKey: `h${i}` }, { ...d, now: 50_000 + i });
    }
    expect(d.sendEmailImpl).toHaveBeenCalledTimes(6);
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
