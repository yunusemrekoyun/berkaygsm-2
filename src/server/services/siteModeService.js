import SiteModeConfig from "../models/SiteModeConfig.js";
import User from "../models/User.js";
import {
  sendMaintenanceAnnouncementEmail,
} from "./emailService.js";
import { connectDB } from "../config/db.js";
import { assertMaintenanceAnnouncementSecretConfigured } from "../utils/maintenanceAnnouncementTokens.js";
import { logger } from "../utils/logger.js";

let announcementDispatchPromise = null;

// Registered customers who have not opted out of site-status e-mails.
const ANNOUNCEMENT_RECIPIENT_FILTER = Object.freeze({
  isDeleted: false,
  role: "user",
  email: { $exists: true, $ne: "" },
  maintenanceAnnouncementsEnabled: { $ne: false },
});

export async function countAnnouncementRecipients() {
  return User.countDocuments(ANNOUNCEMENT_RECIPIENT_FILTER);
}

export function shapeSiteModeConfig(config) {
  if (!config) return null;
  return {
    id: config._id?.toString?.() || String(config._id || ""),
    maintenanceModeEnabled: !!config.maintenanceModeEnabled,
    maintenanceModeUpdatedAt: config.maintenanceModeUpdatedAt || null,
    maintenanceModeUpdatedBy:
      config.maintenanceModeUpdatedBy?._id?.toString?.() ||
      config.maintenanceModeUpdatedBy?.toString?.() ||
      null,
    lastAnnouncementState: config.lastAnnouncementState || "",
    lastAnnouncementQueuedAt: config.lastAnnouncementQueuedAt || null,
    lastAnnouncementCompletedAt: config.lastAnnouncementCompletedAt || null,
    lastAnnouncementRecipientCount: Number(config.lastAnnouncementRecipientCount || 0),
    lastAnnouncementDeliveredCount: Number(
      config.lastAnnouncementDeliveredCount || 0
    ),
    lastAnnouncementFailedCount: Number(config.lastAnnouncementFailedCount || 0),
    lastAnnouncementError: config.lastAnnouncementError || "",
    announcementDispatching: !!config.announcementDispatching,
  };
}

export async function getSiteModeConfig() {
  await connectDB();
  return SiteModeConfig.getSingleton();
}

export async function getSiteModeSnapshot() {
  const config = await getSiteModeConfig();
  return shapeSiteModeConfig(config);
}

async function sendMaintenanceAnnouncementBatch({ enabled }) {
  const config = await getSiteModeConfig();
  const state = enabled ? "enabled" : "disabled";
  const users = await User.find(ANNOUNCEMENT_RECIPIENT_FILTER)
    .select("_id firstName lastName email maintenanceAnnouncementsEnabled")
    .lean();

  let delivered = 0;
  let failed = 0;
  let lastError = "";

  const chunkSize = 20;
  for (let start = 0; start < users.length; start += chunkSize) {
    const chunk = users.slice(start, start + chunkSize);
    const results = await Promise.allSettled(
      chunk.map((user) =>
        sendMaintenanceAnnouncementEmail({
          user,
          enabled,
        })
      )
    );
    for (const [index, result] of results.entries()) {
      const value =
        result.status === "fulfilled"
          ? result.value
          : { ok: false, error: result.reason?.message || "mail-send-failed" };
      if (value?.ok) {
        delivered += 1;
      } else if (!value?.skipped) {
        failed += 1;
        lastError = value?.error || lastError || "mail-send-failed";
        logger.warn(
          {
            enabled,
            userId: chunk[index]?._id?.toString?.() || "",
            err: value?.error || "mail-send-failed",
          },
          "Maintenance announcement email failed"
        );
      }
    }
  }

  config.lastAnnouncementState = state;
  config.lastAnnouncementCompletedAt = new Date();
  config.lastAnnouncementRecipientCount = users.length;
  config.lastAnnouncementDeliveredCount = delivered;
  config.lastAnnouncementFailedCount = failed;
  config.lastAnnouncementError = lastError;
  config.announcementDispatching = false;
  await config.save();

  return {
    state,
    recipients: users.length,
    delivered,
    failed,
    error: lastError,
  };
}

export function dispatchMaintenanceAnnouncement({ enabled }) {
  const run = () =>
    sendMaintenanceAnnouncementBatch({ enabled })
    .catch(async (error) => {
      logger.error(
        { err: error?.message || String(error), enabled },
        "Maintenance announcement dispatch failed"
      );
      const config = await getSiteModeConfig().catch(() => null);
      if (config) {
        config.lastAnnouncementCompletedAt = new Date();
        config.lastAnnouncementError = error?.message || String(error);
        config.announcementDispatching = false;
        await config.save().catch(() => {});
      }
      throw error;
    })
  ;

  const scheduledPromise = announcementDispatchPromise
    ? announcementDispatchPromise.finally(run)
    : run();

  announcementDispatchPromise = scheduledPromise;
  scheduledPromise.finally(() => {
    if (announcementDispatchPromise === scheduledPromise) {
      announcementDispatchPromise = null;
    }
  });

  return scheduledPromise;
}

/**
 * Turns holiday (maintenance) mode on or off. Registered customers are
 * e-mailed about the change only when `notifyUsers` is true.
 * @returns {Promise<{ config: object, changed: boolean, dispatch: object|null }>}
 */
export async function updateSiteMode({ enabled, notifyUsers = true, userId = null }) {
  const config = await getSiteModeConfig();
  const nextEnabled = Boolean(enabled);
  const changed = Boolean(config.maintenanceModeEnabled) !== nextEnabled;
  const shouldAnnounce = changed && Boolean(notifyUsers);

  if (shouldAnnounce) {
    assertMaintenanceAnnouncementSecretConfigured();
  }

  config.maintenanceModeEnabled = nextEnabled;
  config.maintenanceModeUpdatedAt = new Date();
  config.maintenanceModeUpdatedBy = userId || null;

  if (shouldAnnounce) {
    config.announcementDispatching = true;
    config.lastAnnouncementQueuedAt = new Date();
    config.lastAnnouncementError = "";
    config.lastAnnouncementState = nextEnabled ? "enabled" : "disabled";
  }

  await config.save();

  if (changed) {
    logger.info(
      { enabled: nextEnabled, notifyUsers: shouldAnnounce, userId: userId ? String(userId) : null },
      "Site mode changed"
    );
  }

  const dispatch = shouldAnnounce
    ? await dispatchMaintenanceAnnouncement({ enabled: nextEnabled })
    : null;
  const latestConfig = dispatch ? await getSiteModeConfig() : config;

  return { config: latestConfig, changed, dispatch };
}
