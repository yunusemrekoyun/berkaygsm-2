// A maintenance tick started from a request must queue its catalog expiries:
// the request may have closed by the time stock is released.
import { describe, expect, it, vi } from "vitest";

const revalidateTag = vi.fn();
vi.mock("next/cache", () => ({ revalidateTag: (...args) => revalidateTag(...args) }));
vi.mock("../utils/logger.js", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("./paynetSessionLifecycle.js", async () => {
  const { invalidateStorefront, STOREFRONT_TAGS } = await import("./storefrontCache.js");
  return {
    expireDuePaynetSessions: vi.fn(async () => {
      await Promise.resolve();
      invalidateStorefront(STOREFRONT_TAGS.catalog);
    }),
  };
});
vi.mock("./paynetPaymentProcessor.js", () => ({
  recheckStalePaynetSessions: vi.fn(async () => {}),
  retryPendingReviewNotifications: vi.fn(async () => {}),
}));
vi.mock("../config/db.js", () => ({ connectDB: vi.fn(async () => {}) }));

const { kickPaynetSessionMaintenance } = await import("./paynetSessionMaintenanceService.js");
const { pendingStorefrontInvalidations, STOREFRONT_TAGS } = await import("./storefrontCache.js");

describe("paynet maintenance cache expiry", () => {
  it("queues the catalog tag for the next request", async () => {
    await kickPaynetSessionMaintenance();
    expect(revalidateTag).not.toHaveBeenCalled();
    expect(pendingStorefrontInvalidations()).toContain(STOREFRONT_TAGS.catalog);
  });
});
