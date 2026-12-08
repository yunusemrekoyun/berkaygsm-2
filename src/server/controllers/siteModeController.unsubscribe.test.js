import { describe, expect, it, vi } from "vitest";

vi.mock("../errorReporter.js", () => ({ reportServerError: vi.fn() }));
vi.mock("../models/User.js", () => ({ default: { findOne: vi.fn(async () => null) } }));

const { runHandlers } = await import("../adapter.js");
const { unsubscribeMaintenanceAnnouncements } = await import("./siteModeController.js");

function get(query = "") {
  return runHandlers(
    new Request(`http://localhost/api/maintenance-announcements/unsubscribe${query}`),
    { handlers: [unsubscribeMaintenanceAnnouncements] }
  );
}

describe("maintenance announcement unsubscribe page", () => {
  it("answers a missing token with a 400 HTML page", async () => {
    const response = await get();
    expect(response.status).toBe(400);
    expect(response.headers.get("content-type")).toContain("text/html");
    expect(await response.text()).toContain("Geçersiz bağlantı");
  });

  it("answers a forged token with a 400 HTML page", async () => {
    vi.stubEnv("MAINTENANCE_ANNOUNCEMENT_SECRET", "test-secret");
    const response = await get("?token=forged");
    vi.unstubAllEnvs();
    expect(response.status).toBe(400);
    expect(await response.text()).toContain("Bağlantı geçersiz");
  });
});
