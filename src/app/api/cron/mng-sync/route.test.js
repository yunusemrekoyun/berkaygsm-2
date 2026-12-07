import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const connectDB = vi.fn(async () => {});
const syncShippedOrders = vi.fn();
vi.mock("../../../../server/config/db.js", () => ({ connectDB }));
vi.mock("../../../../server/services/orderShipmentService.js", () => ({ syncShippedOrders }));

const { GET, POST } = await import("./route.js");

function request(authorization) {
  const headers = new Headers();
  if (authorization) headers.set("authorization", authorization);
  return new Request("http://localhost/api/cron/mng-sync", { method: "POST", headers });
}

describe("/api/cron/mng-sync", () => {
  beforeEach(() => {
    vi.stubEnv("CRON_SECRET", "");
    vi.stubEnv("MNG_CRON_SECRET", "");
    connectDB.mockClear();
    syncShippedOrders.mockReset();
    syncShippedOrders.mockResolvedValue({ checked: 2, aborted: null });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("is closed (503) when no secret is configured", async () => {
    const res = await GET(request("Bearer anything"));
    expect(res.status).toBe(503);
    expect(syncShippedOrders).not.toHaveBeenCalled();
  });

  it("refuses a missing or wrong bearer secret", async () => {
    vi.stubEnv("CRON_SECRET", "s3cret");
    expect((await POST(request())).status).toBe(401);
    expect((await POST(request("Bearer wrong"))).status).toBe(401);
    expect(syncShippedOrders).not.toHaveBeenCalled();
  });

  it("runs the sync with the right secret and returns the summary", async () => {
    vi.stubEnv("MNG_CRON_SECRET", "legacy");
    const res = await GET(request("Bearer legacy"));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ checked: 2, aborted: null });
    expect(connectDB).toHaveBeenCalled();
  });

  it("answers 502 when the run was aborted by MNG errors", async () => {
    vi.stubEnv("CRON_SECRET", "s3cret");
    syncShippedOrders.mockResolvedValue({ checked: 3, aborted: "errors" });
    expect((await POST(request("Bearer s3cret"))).status).toBe(502);
    syncShippedOrders.mockResolvedValue({ checked: 1, aborted: "config" });
    expect((await POST(request("Bearer s3cret"))).status).toBe(502);
  });

  it("answers 500 when the sync throws", async () => {
    vi.stubEnv("CRON_SECRET", "s3cret");
    syncShippedOrders.mockRejectedValue(new Error("db down"));
    expect((await POST(request("Bearer s3cret"))).status).toBe(500);
  });
});
