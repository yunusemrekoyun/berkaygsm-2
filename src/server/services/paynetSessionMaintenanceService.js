import {
  recheckStalePaynetSessions,
  settleDuePendingPaynetSessions,
  retryPendingReviewNotifications,
} from "./paynetPaymentProcessor.js";
import { connectDB } from "../config/db.js";
import { logger } from "../utils/logger.js";
import { runAsStorefrontBackground } from "./storefrontCache.js";

const CLEANUP_INTERVAL_MS = Math.max(
  30_000,
  Number(process.env.PAYNET_MAINTENANCE_INTERVAL_MS || 60_000) || 60_000
);
const CLEANUP_BATCH_SIZE = Math.max(
  1,
  Number(process.env.PAYNET_MAINTENANCE_BATCH_SIZE || 25) || 25
);

let maintenancePromise = null;
let lastStartedAt = 0;
let timer = null;

async function runStep(name, work) {
  try {
    await work();
  } catch (error) {
    logger.error({ err: error?.message || String(error), step: name }, "Paynet maintenance step failed");
  }
}

export async function runPaynetMaintenanceTick({ now = new Date() } = {}) {
  // 1) Süresi dolmuş pending oturumlar: önce Paynet'e sorulur (callback
  //    kaybolmuş olabilir), ödeme yoksa oturum kapanır ve stok iade edilir.
  await runStep("expire", () => settleDuePendingPaynetSessions({ now, limit: CLEANUP_BATCH_SIZE }));
  // 2) Başarılı bildirim gelmiş ama doğrulanamamış oturumları tekrar dene.
  await runStep("recheck", () => recheckStalePaynetSessions({ now, limit: CLEANUP_BATCH_SIZE }));
  // 3) Gönderilemeyen inceleme e-postalarını tekrar dene.
  await runStep("notify", () => retryPendingReviewNotifications({ limit: CLEANUP_BATCH_SIZE }));
}

export function kickPaynetSessionMaintenance() {
  const now = Date.now();
  if (maintenancePromise) return maintenancePromise;
  if (now - lastStartedAt < CLEANUP_INTERVAL_MS) return Promise.resolve(false);

  lastStartedAt = now;
  // Background scope: catalog expiries from released or finalized stock are
  // queued and flushed by the next request (the starting request may be gone).
  maintenancePromise = runAsStorefrontBackground(() => runPaynetMaintenanceTick())
    .then(() => true)
    .catch((error) => {
      logger.error(
        { err: error?.message || String(error) },
        "Paynet session maintenance tick failed"
      );
      return false;
    })
    .finally(() => {
      maintenancePromise = null;
    });

  return maintenancePromise;
}

/**
 * Starts a process-wide timer so expiry and payment re-checks run even when
 * the site gets no traffic. Safe to call more than once; the timer does not
 * keep the process alive.
 */
export function startPaynetMaintenanceTimer() {
  if (timer || globalThis.__paynetMaintenanceTimer) return false;
  timer = setInterval(() => {
    connectDB()
      .then(() => kickPaynetSessionMaintenance())
      .catch((error) =>
        logger.error(
          { err: error?.message || String(error) },
          "Paynet session maintenance could not reach the database"
        )
      );
  }, CLEANUP_INTERVAL_MS);
  timer.unref?.();
  globalThis.__paynetMaintenanceTimer = timer;
  return true;
}

export function stopPaynetMaintenanceTimer() {
  const active = timer || globalThis.__paynetMaintenanceTimer;
  if (active) clearInterval(active);
  timer = null;
  globalThis.__paynetMaintenanceTimer = null;
}
