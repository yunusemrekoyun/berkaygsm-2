import { expireDuePaynetSessions } from "./paynetSessionLifecycle.js";
import { logger } from "../utils/logger.js";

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

async function runCleanupTick() {
  // Süre dolumu + stok iadesi tek merkezden: paynetSessionLifecycle.
  await expireDuePaynetSessions({ now: new Date(), limit: CLEANUP_BATCH_SIZE });
}

export function kickPaynetSessionMaintenance() {
  const now = Date.now();
  if (maintenancePromise) return maintenancePromise;
  if (now - lastStartedAt < CLEANUP_INTERVAL_MS) return Promise.resolve(false);

  lastStartedAt = now;
  maintenancePromise = runCleanupTick()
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
