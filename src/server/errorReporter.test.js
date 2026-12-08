import { EventEmitter } from "events";
import { beforeEach, describe, expect, it, vi } from "vitest";

const notifyAlert = vi.fn().mockResolvedValue(true);
const loggerError = vi.fn();
vi.mock("./services/alertService.js", () => ({ notifyAlert }));
vi.mock("./utils/logger.js", () => ({
  logger: { error: loggerError, warn: vi.fn(), info: vi.fn() },
}));

const { registerProcessHooks, reportProcessError, reportServerError, resetProcessHooksForTests } = await import(
  "./errorReporter.js"
);

describe("errorReporter", () => {
  beforeEach(() => {
    notifyAlert.mockClear();
    loggerError.mockClear();
    resetProcessHooksForTests();
  });

  it("logs once with route context and alerts with a route+error dedupe key", () => {
    const error = new TypeError("boom");
    reportServerError(error, {
      errorId: "abc",
      method: "POST",
      route: "/orders",
      path: "/api/orders",
      status: 500,
      userId: "u1",
    });
    expect(loggerError).toHaveBeenCalledTimes(1);
    const [entry] = loggerError.mock.calls[0];
    expect(entry).toMatchObject({
      errorId: "abc",
      method: "POST",
      route: "/orders",
      status: 500,
      userId: "u1",
      err: { name: "TypeError", message: "boom" },
    });
    expect(entry.err.stack).toContain("TypeError");
    expect(notifyAlert).toHaveBeenCalledTimes(1);
    expect(notifyAlert.mock.calls[0][0].dedupeKey).toBe("api:POST:/orders:TypeError");
    expect(notifyAlert.mock.calls[0][0].dedupeWindowMs).toBe(60 * 60 * 1000);
  });

  it("lets a caller widen the alert dedupe window", () => {
    reportServerError(new Error("x"), { method: "GET", route: "/cron/x", dedupeWindowMs: 5 * 60 * 60 * 1000 });
    expect(notifyAlert.mock.calls[0][0].dedupeWindowMs).toBe(5 * 60 * 60 * 1000);
  });

  it("alerts on process-level errors with critical level", () => {
    reportProcessError("uncaughtException", new RangeError("deep"));
    expect(notifyAlert).toHaveBeenCalledTimes(1);
    expect(notifyAlert.mock.calls[0][0]).toMatchObject({
      level: "critical",
      details: "RangeError: deep",
    });
  });

  it("never throws even if the logger fails", () => {
    loggerError.mockImplementationOnce(() => {
      throw new Error("logger broken");
    });
    expect(() => reportServerError(new Error("x"), {})).not.toThrow();
  });

  it("registers process hooks once without swallowing crashes", () => {
    const proc = new EventEmitter();
    expect(registerProcessHooks(proc)).toBe(true);
    expect(registerProcessHooks(proc)).toBe(false);
    expect(proc.listenerCount("uncaughtExceptionMonitor")).toBe(1);
    expect(proc.listenerCount("uncaughtException")).toBe(0);

    // Only our listener: rethrow so Node's default crash behaviour is kept.
    expect(() => proc.emit("unhandledRejection", new Error("lonely"))).toThrow("lonely");

    // Another handler (Next.js) exists: just report.
    proc.on("unhandledRejection", () => {});
    expect(() => proc.emit("unhandledRejection", new Error("handled"))).not.toThrow();
    expect(loggerError).toHaveBeenCalledTimes(2);
  });
});
