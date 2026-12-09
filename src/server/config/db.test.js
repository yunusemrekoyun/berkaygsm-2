import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const handlers = {};
  return {
    handlers,
    connect: vi.fn(),
    set: vi.fn(),
    startSession: vi.fn(),
    ping: vi.fn(),
    connection: {
      readyState: 0,
      db: null,
      on: vi.fn((event, fn) => {
        handlers[event] = fn;
      }),
      startSession: null,
    },
    logger: {
      error: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
    },
    notifyAlert: vi.fn(),
    recordAlertBurst: vi.fn(() => false),
  };
});

vi.mock("../services/alertService.js", () => ({
  notifyAlert: mocks.notifyAlert,
  recordAlertBurst: mocks.recordAlertBurst,
}));

vi.mock("mongoose", () => {
  mocks.connection.startSession = mocks.startSession;
  return {
    default: {
      connect: mocks.connect,
      connection: mocks.connection,
      set: mocks.set,
      // Deliberately present: the transaction helper must NOT use the
      // mongoose-level helper, only the shared connection.
      startSession: vi.fn(() => {
        throw new Error("mongoose.startSession must not be used");
      }),
    },
  };
});

vi.mock("../utils/logger.js", () => ({
  logger: mocks.logger,
}));

async function loadDb() {
  return import("./db.js");
}

function connectSucceeds() {
  mocks.connect.mockImplementation(async () => {
    mocks.connection.readyState = 1;
  });
}

describe("connectDB", () => {
  beforeEach(() => {
    vi.resetModules();
    delete globalThis.__ceplifeMongoState;
    process.env.MONGODB_URI = "mongodb://localhost:27017/ceplife-test";

    mocks.connect.mockReset();
    mocks.set.mockReset();
    mocks.startSession.mockReset();
    mocks.ping.mockReset();
    mocks.connection.readyState = 0;
    mocks.connection.db = null;
    mocks.connection.on.mockClear();
    for (const key of Object.keys(mocks.handlers)) delete mocks.handlers[key];
    mocks.logger.error.mockReset();
    mocks.logger.info.mockReset();
    mocks.logger.warn.mockReset();
    mocks.notifyAlert.mockReset();
    mocks.recordAlertBurst.mockReset().mockReturnValue(false);
  });

  it("alerts when the initial connect fails", async () => {
    mocks.connect.mockRejectedValueOnce(new Error("bad auth"));
    const { connectDB } = await loadDb();
    await expect(connectDB()).rejects.toThrow("bad auth");
    expect(mocks.notifyAlert).toHaveBeenCalledWith(
      expect.objectContaining({ level: "critical", dedupeKey: "mongo:connect-failed", details: "bad auth" })
    );
  });

  it("alerts only when disconnects pile up", async () => {
    connectSucceeds();
    const { connectDB } = await loadDb();
    await connectDB();

    mocks.handlers.disconnected();
    expect(mocks.notifyAlert).not.toHaveBeenCalled();
    expect(mocks.recordAlertBurst).toHaveBeenCalledWith(
      "mongo:disconnected",
      expect.objectContaining({ threshold: 3 })
    );

    mocks.recordAlertBurst.mockReturnValueOnce(true);
    mocks.handlers.disconnected();
    expect(mocks.notifyAlert).toHaveBeenCalledTimes(1);
    expect(mocks.notifyAlert.mock.calls[0][0].dedupeKey).toBe("mongo:disconnect-storm");
  });

  it("alerts once when the connection stays down after a disconnect", async () => {
    vi.useFakeTimers();
    try {
      connectSucceeds();
      const { connectDB, STILL_DOWN_ALERT_MS } = await loadDb();
      await connectDB();

      // Reconnects in time: no alert.
      mocks.connection.readyState = 0;
      mocks.handlers.disconnected();
      vi.advanceTimersByTime(STILL_DOWN_ALERT_MS / 2);
      mocks.connection.readyState = 1;
      mocks.handlers.reconnected();
      vi.advanceTimersByTime(STILL_DOWN_ALERT_MS);
      expect(mocks.notifyAlert).not.toHaveBeenCalled();

      // Stays down: one alert.
      mocks.connection.readyState = 0;
      mocks.handlers.disconnected();
      mocks.handlers.disconnected();
      vi.advanceTimersByTime(STILL_DOWN_ALERT_MS + 1);
      expect(mocks.notifyAlert).toHaveBeenCalledTimes(1);
      expect(mocks.notifyAlert.mock.calls[0][0]).toMatchObject({
        level: "critical",
        dedupeKey: "mongo:down",
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("connects exactly once with explicit options, even under concurrent calls", async () => {
    connectSucceeds();
    const { connectDB, MONGO_CONNECT_OPTIONS } = await loadDb();

    await Promise.all([connectDB(), connectDB(), connectDB()]);
    await connectDB();

    expect(mocks.connect).toHaveBeenCalledTimes(1);
    expect(mocks.connect).toHaveBeenCalledWith(
      process.env.MONGODB_URI,
      MONGO_CONNECT_OPTIONS
    );
    expect(MONGO_CONNECT_OPTIONS).toMatchObject({
      appName: "ceplife-web",
      serverSelectionTimeoutMS: 10_000,
      retryWrites: true,
    });
    expect(MONGO_CONNECT_OPTIONS.maxPoolSize).toBeGreaterThan(0);
  });

  it("does not open a new connection when mongoose is already connected", async () => {
    mocks.connection.readyState = 1;
    const { connectDB } = await loadDb();

    await connectDB();

    expect(mocks.connect).not.toHaveBeenCalled();
  });

  it("never calls mongoose.connect again after a disconnect (driver reconnects)", async () => {
    connectSucceeds();
    const { connectDB } = await loadDb();
    await connectDB();

    // Atlas primary election / network blip.
    mocks.connection.readyState = 0;
    mocks.handlers.disconnected();
    await connectDB();

    mocks.connection.readyState = 2;
    await connectDB();

    mocks.connection.readyState = 1;
    mocks.handlers.reconnected();
    await connectDB();

    expect(mocks.connect).toHaveBeenCalledTimes(1);
    expect(mocks.logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ event: "mongo.disconnected" }),
      expect.any(String)
    );
    expect(mocks.logger.info).toHaveBeenCalledWith(
      expect.objectContaining({ event: "mongo.reconnected" }),
      expect.any(String)
    );
  });

  it("an error event after connecting does not trigger a reconnect", async () => {
    connectSucceeds();
    const { connectDB } = await loadDb();
    await connectDB();

    mocks.connection.readyState = 0;
    mocks.handlers.error(new Error("socket closed"));
    await connectDB();

    expect(mocks.connect).toHaveBeenCalledTimes(1);
  });

  it("retries only when the initial connect failed before ever connecting", async () => {
    mocks.connect
      .mockRejectedValueOnce(new Error("temporary atlas outage"))
      .mockImplementationOnce(async () => {
        mocks.connection.readyState = 1;
      });

    const { connectDB } = await loadDb();

    await expect(connectDB()).rejects.toThrow("temporary atlas outage");
    await expect(connectDB()).resolves.toBeUndefined();
    expect(mocks.connect).toHaveBeenCalledTimes(2);

    // After a successful connect, a later disconnect must not retry.
    mocks.connection.readyState = 0;
    await connectDB();
    expect(mocks.connect).toHaveBeenCalledTimes(2);
  });

  it("skips connecting when MONGODB_URI is missing", async () => {
    delete process.env.MONGODB_URI;
    const { connectDB } = await loadDb();

    await connectDB();

    expect(mocks.connect).not.toHaveBeenCalled();
  });
});

describe("checkDbHealth", () => {
  beforeEach(() => {
    vi.resetModules();
    delete globalThis.__ceplifeMongoState;
    mocks.ping.mockReset();
    mocks.logger.warn.mockReset();
    mocks.connection.readyState = 1;
    mocks.connection.db = { admin: () => ({ ping: mocks.ping }) };
  });

  it("reports up when connected and ping succeeds", async () => {
    mocks.ping.mockResolvedValue({ ok: 1 });
    const { checkDbHealth } = await loadDb();

    const result = await checkDbHealth();

    expect(result.ok).toBe(true);
    expect(result.readyState).toBe("connected");
    expect(mocks.ping).toHaveBeenCalledTimes(1);
  });

  it("reports down without pinging when not connected", async () => {
    mocks.connection.readyState = 0;
    const { checkDbHealth } = await loadDb();

    await expect(checkDbHealth()).resolves.toEqual({
      ok: false,
      readyState: "disconnected",
    });
    expect(mocks.ping).not.toHaveBeenCalled();
  });

  it("reports down only when every ping attempt fails or times out", async () => {
    const { checkDbHealth } = await loadDb();

    mocks.ping.mockRejectedValue(new Error("boom"));
    await expect(checkDbHealth({ attemptsMs: [10, 10] })).resolves.toMatchObject({ ok: false });
    expect(mocks.ping).toHaveBeenCalledTimes(2);
    expect(mocks.logger.warn).toHaveBeenCalledTimes(1);

    mocks.ping.mockReset();
    mocks.ping.mockImplementation(() => new Promise(() => {}));
    await expect(checkDbHealth({ attemptsMs: [10, 10] })).resolves.toMatchObject({
      ok: false,
    });
  });

  it("stays up when one slow ping is followed by a good one", async () => {
    const { checkDbHealth } = await loadDb();
    mocks.ping
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockResolvedValueOnce({ ok: 1 });

    await expect(checkDbHealth({ attemptsMs: [10, 50] })).resolves.toMatchObject({ ok: true });
    expect(mocks.ping).toHaveBeenCalledTimes(2);
    expect(mocks.logger.warn).not.toHaveBeenCalled();
  });
});

describe("healthHandler", () => {
  function makeRes() {
    return {
      statusCode: 200,
      headers: {},
      body: undefined,
      setHeader(key, value) {
        this.headers[key] = value;
        return this;
      },
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(payload) {
        this.body = payload;
        return this;
      },
    };
  }

  beforeEach(() => {
    vi.resetModules();
    mocks.ping.mockReset();
    mocks.connection.db = { admin: () => ({ ping: mocks.ping }) };
  });

  it("returns 200 when the DB is up", async () => {
    mocks.connection.readyState = 1;
    mocks.ping.mockResolvedValue({ ok: 1 });
    const { healthHandler } = await import("../db/healthHandler.js");
    const res = makeRes();

    await healthHandler({}, res);

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ ok: true, db: "up" });
  });

  it("returns 503 when the DB is down", async () => {
    mocks.connection.readyState = 0;
    const { healthHandler } = await import("../db/healthHandler.js");
    const res = makeRes();

    await healthHandler({}, res);

    expect(res.statusCode).toBe(503);
    expect(res.body).toEqual({ ok: false, db: "down" });
    expect(res.expectedServerError).toBe(true);
  });
});

describe("runInMongoTransaction", () => {
  function makeSession() {
    return {
      withTransaction: vi.fn(async (fn) => fn()),
      endSession: vi.fn(async () => {}),
    };
  }

  beforeEach(() => {
    vi.resetModules();
    delete globalThis.__ceplifeMongoState;
    process.env.MONGODB_URI = "mongodb://localhost:27017/ceplife-test";
    mocks.connect.mockReset();
    mocks.startSession.mockReset();
    mocks.connection.readyState = 1;
  });

  it("starts the session from the shared mongoose connection and passes it to work", async () => {
    const session = makeSession();
    mocks.startSession.mockResolvedValue(session);
    const { runInMongoTransaction } = await import("../db/transaction.js");

    const work = vi.fn(async () => "done");
    const result = await runInMongoTransaction(work);

    expect(result).toBe("done");
    expect(mocks.startSession).toHaveBeenCalledTimes(1);
    expect(mocks.connect).not.toHaveBeenCalled();
    expect(work).toHaveBeenCalledWith(session, { atomic: true });
    expect(session.endSession).toHaveBeenCalledTimes(1);
  });

  it("falls back to non-atomic execution when transactions are unsupported", async () => {
    const session = makeSession();
    session.withTransaction.mockRejectedValueOnce(
      new Error("Transaction numbers are only allowed on a replica set member")
    );
    mocks.startSession.mockResolvedValue(session);
    const { runInMongoTransaction } = await import("../db/transaction.js");

    const work = vi.fn(async () => "fallback");
    const result = await runInMongoTransaction(work);

    expect(result).toBe("fallback");
    expect(work).toHaveBeenCalledWith(null, { atomic: false });
    expect(session.endSession).toHaveBeenCalledTimes(1);
  });

  it("rethrows other errors and always ends the session", async () => {
    const session = makeSession();
    mocks.startSession.mockResolvedValue(session);
    const { runInMongoTransaction } = await import("../db/transaction.js");

    await expect(
      runInMongoTransaction(async () => {
        throw new Error("stock conflict");
      })
    ).rejects.toThrow("stock conflict");
    expect(session.endSession).toHaveBeenCalledTimes(1);
  });
});

describe("connectDBForRead (storefront rendering)", () => {
  beforeEach(() => {
    vi.resetModules();
    delete globalThis.__ceplifeMongoState;
    process.env.MONGODB_URI = "mongodb://localhost:27017/ceplife-test";
    mocks.connect.mockReset();
    mocks.connection.readyState = 0;
  });

  it("returns at once when the connection is up", async () => {
    mocks.connection.readyState = 1;
    const { connectDBForRead } = await import("./db.js");
    await expect(connectDBForRead()).resolves.toBeUndefined();
    expect(mocks.connect).not.toHaveBeenCalled();
  });

  it("connects on first use", async () => {
    mocks.connect.mockImplementation(async () => {
      mocks.connection.readyState = 1;
    });
    const { connectDBForRead } = await import("./db.js");
    await expect(connectDBForRead()).resolves.toBeUndefined();
    expect(mocks.connect).toHaveBeenCalledTimes(1);
  });

  it("fails fast while the driver reconnects after an outage", async () => {
    mocks.connect.mockImplementation(async () => {
      mocks.connection.readyState = 1;
    });
    const { connectDB, connectDBForRead } = await import("./db.js");
    await connectDB();
    mocks.connection.readyState = 0;
    const started = Date.now();
    await expect(connectDBForRead()).rejects.toMatchObject({ code: "DB_UNAVAILABLE" });
    expect(Date.now() - started).toBeLessThan(100);
    expect(mocks.connect).toHaveBeenCalledTimes(1);
  });

  it("fails fast without a connection string", async () => {
    delete process.env.MONGODB_URI;
    const { connectDBForRead } = await import("./db.js");
    await expect(connectDBForRead()).rejects.toMatchObject({ code: "DB_UNAVAILABLE" });
    expect(mocks.connect).not.toHaveBeenCalled();
  });
});
