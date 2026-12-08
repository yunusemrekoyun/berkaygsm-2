import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const connectDB = vi.fn(async () => {});
const runMonthlyReport = vi.fn();
const reportServerError = vi.fn();
vi.mock("../../../../server/config/db.js", () => ({ connectDB }));
vi.mock("../../../../server/services/reportService.js", () => ({ runMonthlyReport }));
vi.mock("../../../../server/errorReporter.js", () => ({ reportServerError }));

const { GET } = await import("./route.js");

function request() {
  return new Request("http://localhost/api/cron/monthly-report", {
    headers: { authorization: "Bearer s3cret" },
  });
}

describe("/api/cron/monthly-report", () => {
  beforeEach(() => {
    vi.stubEnv("CRON_SECRET", "s3cret");
    runMonthlyReport.mockReset();
    reportServerError.mockReset();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("asks for an alert dedupe window longer than the systemd retry span", async () => {
    runMonthlyReport.mockRejectedValue(new Error("db down"));
    const res = await GET(request());
    expect(res.status).toBe(500);
    expect(reportServerError).toHaveBeenCalledTimes(1);
    const context = reportServerError.mock.calls[0][1];
    expect(context.dedupeWindowMs).toBeGreaterThan(4 * 60 * 60 * 1000);
  });
});
