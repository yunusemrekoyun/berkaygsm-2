import mongoose from "mongoose";
import { logger } from "../utils/logger.js";
import { notifyAlert, recordAlertBurst } from "../services/alertService.js";

/**
 * Single source of truth for the process-wide MongoDB connection.
 *
 * Invariants (audit data-01 / logs-01):
 * - mongoose.connect() succeeds at most once per process. Once a MongoClient
 *   has connected, the driver owns reconnection (topology monitoring +
 *   retryable reads/writes). We NEVER call mongoose.connect() again on
 *   "disconnected": doing so replaces mongoose.connection.client with a new
 *   MongoClient while other code still holds sessions from the old one, which
 *   surfaces as "ClientSession must be from the same MongoClient" until the
 *   process restarts.
 * - Only an initial connect that failed before ever succeeding is retried
 *   (on the next connectDB() call).
 */

export const MONGO_CONNECT_OPTIONS = Object.freeze({
  appName: "ceplife-web",
  serverSelectionTimeoutMS: 10_000,
  connectTimeoutMS: 10_000,
  socketTimeoutMS: 45_000,
  maxPoolSize: 20,
  retryWrites: true,
  retryReads: true,
});

// Two short tries: Atlas (shared tier) sometimes answers a ping late for a
// moment; one slow ping must not report the database as down. Both fit in the
// container healthcheck's 5 s timeout.
const HEALTH_PING_ATTEMPTS_MS = [2_500, 2_000];
// One alert when the driver drops the connection this many times in the window.
const DISCONNECT_ALERT_THRESHOLD = 3;
const DISCONNECT_ALERT_WINDOW_MS = 10 * 60 * 1000;
// One alert when a single disconnect is not followed by a reconnect in time
// (a long outage fires "disconnected" only once).
export const STILL_DOWN_ALERT_MS = 2 * 60 * 1000;

const READY_STATE_NAMES = {
  0: "disconnected",
  1: "connected",
  2: "connecting",
  3: "disconnecting",
};

const globalMongoState =
  globalThis.__ceplifeMongoState ||
  (globalThis.__ceplifeMongoState = {
    promise: null,
    eventsAttached: false,
    everConnected: false,
    downTimer: null,
  });

function clearDownTimer() {
  if (globalMongoState.downTimer) {
    clearTimeout(globalMongoState.downTimer);
    globalMongoState.downTimer = null;
  }
}

function startDownTimer() {
  if (globalMongoState.downTimer) return;
  const timer = setTimeout(() => {
    globalMongoState.downTimer = null;
    if (mongoose.connection.readyState === 1) return;
    void notifyAlert({
      level: "critical",
      title: "Veritabanı bağlantısı geri gelmedi",
      details: `Bağlantı koptuktan sonra ${Math.round(STILL_DOWN_ALERT_MS / 60000)} dakikadır yeniden kurulamadı.`,
      dedupeKey: "mongo:down",
    });
  }, STILL_DOWN_ALERT_MS);
  // Never keep the process alive just for this alert.
  timer.unref?.();
  globalMongoState.downTimer = timer;
}

function readyStateName(state) {
  return READY_STATE_NAMES[state] || "unknown";
}

function errorMessage(error) {
  return error?.message || String(error);
}

function attachConnectionEventHandlers() {
  if (globalMongoState.eventsAttached) return;
  globalMongoState.eventsAttached = true;

  const conn = mongoose.connection;

  conn.on("connected", () => {
    clearDownTimer();
    logger.info({ event: "mongo.connected" }, "Mongo connected");
  });

  conn.on("disconnected", () => {
    // Intentionally no reconnect / promise reset here: the driver reconnects
    // the existing MongoClient by itself.
    logger.warn(
      { event: "mongo.disconnected" },
      "Mongo disconnected; driver will reconnect automatically"
    );
    startDownTimer();
    if (
      recordAlertBurst("mongo:disconnected", {
        threshold: DISCONNECT_ALERT_THRESHOLD,
        windowMs: DISCONNECT_ALERT_WINDOW_MS,
      })
    ) {
      void notifyAlert({
        level: "critical",
        title: "Veritabanı bağlantısı sık kopuyor",
        details: `Son 10 dakikada en az ${DISCONNECT_ALERT_THRESHOLD} kez bağlantı koptu.`,
        dedupeKey: "mongo:disconnect-storm",
      });
    }
  });

  conn.on("reconnected", () => {
    clearDownTimer();
    logger.info({ event: "mongo.reconnected" }, "Mongo reconnected");
  });

  conn.on("error", (error) => {
    logger.error(
      {
        event: "mongo.error",
        err: errorMessage(error),
        readyState: readyStateName(conn.readyState),
      },
      "Mongo connection emitted an error"
    );
  });
}

export async function connectDB() {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    logger.warn(
      { event: "mongo.missing_uri" },
      "MONGODB_URI bulunamadı. DB bağlantısı atlanıyor."
    );
    return;
  }

  attachConnectionEventHandlers();

  // Once a client has connected (even if it is currently reconnecting), keep
  // using it. Never open a second MongoClient.
  if (globalMongoState.everConnected) return;
  if (mongoose.connection.readyState === 1) {
    globalMongoState.everConnected = true;
    return;
  }

  if (!globalMongoState.promise) {
    mongoose.set("strictQuery", true);
    globalMongoState.promise = mongoose
      .connect(uri, MONGO_CONNECT_OPTIONS)
      .then(() => {
        globalMongoState.everConnected = true;
        logger.info(
          {
            event: "mongo.initial_connect",
            appName: MONGO_CONNECT_OPTIONS.appName,
          },
          "✅ Mongo connected"
        );
      })
      .catch((error) => {
        // The initial connect never succeeded, so no session can exist on
        // this client: it is safe to let the next connectDB() call retry.
        globalMongoState.promise = null;
        logger.error(
          { event: "mongo.initial_connect_failed", err: errorMessage(error) },
          "Mongo connection failed"
        );
        void notifyAlert({
          level: "critical",
          title: "Veritabanına bağlanılamadı",
          details: errorMessage(error),
          dedupeKey: "mongo:connect-failed",
        });
        throw error;
      });
  }

  await globalMongoState.promise;
}

/**
 * For storefront page rendering only: connect on first use, but once the app
 * has been connected and the driver is reconnecting (or there is no URI),
 * fail immediately instead of letting every query wait for Mongoose's command
 * buffer (10 s each). Callers already degrade (cached data / client fetch) on
 * error, so a DB blip costs a fast fallback instead of a 20 s blank page.
 */
export class DatabaseUnavailableError extends Error {
  constructor() {
    super("Veritabanı şu anda kullanılamıyor");
    this.name = "DatabaseUnavailableError";
    this.code = "DB_UNAVAILABLE";
  }
}

export async function connectDBForRead() {
  if (mongoose.connection.readyState === 1) return;
  if (!process.env.MONGODB_URI) throw new DatabaseUnavailableError();
  if (!globalMongoState.everConnected) {
    await connectDB();
    if (mongoose.connection.readyState === 1) return;
  }
  throw new DatabaseUnavailableError();
}

function withTimeout(promise, ms) {
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("ping timeout")), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Lightweight DB health probe: readyState + admin ping.
 * Returns a small, non-sensitive object (no URI, host or error details).
 */
export async function checkDbHealth({ attemptsMs = HEALTH_PING_ATTEMPTS_MS } = {}) {
  const conn = mongoose.connection;
  const startedAt = Date.now();
  let lastError = null;
  for (const timeoutMs of attemptsMs) {
    if (conn.readyState !== 1 || !conn.db) {
      return { ok: false, readyState: readyStateName(conn.readyState) };
    }
    try {
      await withTimeout(conn.db.admin().ping(), timeoutMs);
      return {
        ok: true,
        readyState: readyStateName(conn.readyState),
        latencyMs: Date.now() - startedAt,
      };
    } catch (error) {
      lastError = error;
    }
  }
  logger.warn(
    { event: "mongo.health_ping_failed", err: errorMessage(lastError), attempts: attemptsMs.length },
    "Mongo health ping failed"
  );
  return { ok: false, readyState: readyStateName(conn.readyState) };
}
