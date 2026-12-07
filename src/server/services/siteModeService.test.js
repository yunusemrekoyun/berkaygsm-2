import { beforeEach, describe, expect, it, vi } from "vitest";

let config;
vi.mock("../config/db.js", () => ({ connectDB: vi.fn(async () => {}) }));
vi.mock("../models/SiteModeConfig.js", () => ({
  default: { getSingleton: vi.fn(async () => config) },
}));
const userFind = vi.fn();
vi.mock("../models/User.js", () => ({
  default: {
    find: (...args) => {
      userFind(...args);
      const chain = { select: () => chain, lean: async () => [{ _id: "u1", email: "a@example.com" }] };
      return chain;
    },
    countDocuments: vi.fn(async () => 7),
  },
}));
const sendMaintenanceAnnouncementEmail = vi.fn(async () => ({ ok: true }));
vi.mock("./emailService.js", () => ({ sendMaintenanceAnnouncementEmail }));
const assertSecret = vi.fn();
vi.mock("../utils/maintenanceAnnouncementTokens.js", () => ({
  assertMaintenanceAnnouncementSecretConfigured: () => assertSecret(),
}));

const { countAnnouncementRecipients, updateSiteMode } = await import("./siteModeService.js");

beforeEach(() => {
  vi.clearAllMocks();
  config = {
    maintenanceModeEnabled: false,
    announcementDispatching: false,
    save: vi.fn(async () => {}),
  };
});

describe("holiday mode", () => {
  it("can be turned on without e-mailing users", async () => {
    const result = await updateSiteMode({ enabled: true, notifyUsers: false, userId: "admin" });
    expect(result.changed).toBe(true);
    expect(result.dispatch).toBeNull();
    expect(config.maintenanceModeEnabled).toBe(true);
    expect(config.announcementDispatching).toBe(false);
    expect(assertSecret).not.toHaveBeenCalled();
    expect(userFind).not.toHaveBeenCalled();
    expect(sendMaintenanceAnnouncementEmail).not.toHaveBeenCalled();
  });

  it("e-mails users when asked", async () => {
    const result = await updateSiteMode({ enabled: true, notifyUsers: true });
    expect(assertSecret).toHaveBeenCalled();
    expect(sendMaintenanceAnnouncementEmail).toHaveBeenCalledTimes(1);
    expect(result.dispatch).toMatchObject({ state: "enabled", recipients: 1, delivered: 1 });
  });

  it("does not e-mail when nothing changes", async () => {
    config.maintenanceModeEnabled = true;
    const result = await updateSiteMode({ enabled: true, notifyUsers: true });
    expect(result.changed).toBe(false);
    expect(sendMaintenanceAnnouncementEmail).not.toHaveBeenCalled();
  });

  it("counts the recipients", async () => {
    expect(await countAnnouncementRecipients()).toBe(7);
  });
});
