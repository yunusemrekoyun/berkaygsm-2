import { afterEach, describe, expect, it, vi } from "vitest";

const calls = [];
vi.mock("./paynetSessionLifecycle.js", () => ({
  expireDuePaynetSessions: vi.fn(async () => {
    calls.push("expire");
    throw new Error("db hiccup");
  }),
}));
vi.mock("./paynetPaymentProcessor.js", () => ({
  recheckStalePaynetSessions: vi.fn(async () => calls.push("recheck")),
  retryPendingReviewNotifications: vi.fn(async () => calls.push("notify")),
}));
vi.mock("../config/db.js", () => ({ connectDB: vi.fn(async () => {}) }));

const {
  runPaynetMaintenanceTick,
  startPaynetMaintenanceTimer,
  stopPaynetMaintenanceTimer,
} = await import("./paynetSessionMaintenanceService.js");

afterEach(() => {
  stopPaynetMaintenanceTimer();
  vi.restoreAllMocks();
});

describe("paynet maintenance", () => {
  it("runs every step even when an earlier one fails", async () => {
    calls.length = 0;
    await runPaynetMaintenanceTick();
    expect(calls).toEqual(["expire", "recheck", "notify"]);
  });

  it("starts one unref'd timer per process", () => {
    const unref = vi.fn();
    const spy = vi.spyOn(globalThis, "setInterval").mockReturnValue({ unref });
    vi.spyOn(globalThis, "clearInterval").mockImplementation(() => {});

    expect(startPaynetMaintenanceTimer()).toBe(true);
    expect(startPaynetMaintenanceTimer()).toBe(false);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(unref).toHaveBeenCalledTimes(1);
  });
});
