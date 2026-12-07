import { beforeEach, describe, expect, it, vi } from "vitest";

// ─── in-memory PaynetSession fake ─────────────────────────────────────────────
const store = new Map();
const releaseReservedStock = vi.fn(async () => {});

function getPath(doc, path) {
  return path.split(".").reduce((acc, key) => (acc == null ? undefined : acc[key]), doc);
}

function setPath(doc, path, value) {
  const keys = path.split(".");
  let cursor = doc;
  keys.slice(0, -1).forEach((key) => {
    if (cursor[key] == null || typeof cursor[key] !== "object") cursor[key] = {};
    cursor = cursor[key];
  });
  cursor[keys[keys.length - 1]] = value;
}

function matches(doc, filter) {
  return Object.entries(filter).every(([key, cond]) => {
    const value = key === "_id" ? doc._id : getPath(doc, key);
    if (cond && typeof cond === "object" && !(cond instanceof Date)) {
      if ("$in" in cond) return cond.$in.includes(value);
      if ("$lte" in cond) return value != null && value.getTime() <= cond.$lte.getTime();
    }
    return value === cond;
  });
}

function query(result) {
  const chain = {
    select: () => chain,
    sort: () => chain,
    limit: (n) => {
      chain._limit = n;
      return chain;
    },
    lean: () => chain,
    then: (resolve, reject) => {
      const value = typeof result === "function" ? result(chain._limit) : result;
      return Promise.resolve(value).then(resolve, reject);
    },
  };
  return chain;
}

const clone = (doc) => (doc ? structuredClone(doc) : null);

vi.mock("../models/PaynetSession.js", () => ({
  default: {
    find: vi.fn((filter) =>
      query((limit) => {
        const rows = [...store.values()].filter((doc) => matches(doc, filter));
        return (limit ? rows.slice(0, limit) : rows).map(clone);
      })
    ),
    findOneAndUpdate: vi.fn((filter, update, options = {}) =>
      query(() => {
        const doc = [...store.values()].find((row) => matches(row, filter));
        if (!doc) return null;
        const before = clone(doc);
        Object.entries(update.$set || {}).forEach(([path, value]) => setPath(doc, path, value));
        return options.new ? clone(doc) : before;
      })
    ),
  },
}));

vi.mock("../controllers/orderController.js", () => ({
  releaseReservedStock: (...args) => releaseReservedStock(...args),
  runInMongoTransaction: async (work) => work(null, { atomic: false }),
}));

vi.mock("../utils/logger.js", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

const {
  expirePaynetSession,
  expireDuePaynetSessions,
  releasePaynetSessionReservation,
  releaseLeakedPaynetReservations,
} = await import("./paynetSessionLifecycle.js");

const NOW = new Date("2026-12-07T12:00:00Z");
const PAST = new Date("2026-12-07T11:00:00Z");
const FUTURE = new Date("2026-12-07T13:00:00Z");
const ENTRIES = [{ productId: "p1", qty: 2, color: null, size: null, attribute: null }];

function seed(id, overrides = {}) {
  store.set(id, {
    _id: id,
    referanceNo: `REF-${id}`,
    status: "pending",
    fingerprintKey: `fp-${id}`,
    expiresAt: PAST,
    stockReservation: { state: "reserved", entries: ENTRIES, reservedAt: PAST },
    ...overrides,
  });
}

beforeEach(() => {
  store.clear();
  releaseReservedStock.mockClear();
});

describe("expirePaynetSession", () => {
  it("expires a due pending session and releases its stock", async () => {
    seed("s1");
    const result = await expirePaynetSession("s1", { now: NOW });

    expect(result).toEqual({ expired: true, released: true });
    const doc = store.get("s1");
    expect(doc.status).toBe("expired");
    expect(doc.fingerprintKey).toBeNull();
    expect(doc.stockReservation.state).toBe("released");
    expect(doc.stockReservation.releasedAt).toEqual(NOW);
    expect(releaseReservedStock).toHaveBeenCalledTimes(1);
    expect(releaseReservedStock).toHaveBeenCalledWith(ENTRIES, { session: null });
  });

  it("is idempotent: a second call releases nothing", async () => {
    seed("s1");
    await expirePaynetSession("s1", { now: NOW });
    const again = await expirePaynetSession("s1", { now: NOW });

    expect(again).toEqual({ expired: false, released: false });
    expect(releaseReservedStock).toHaveBeenCalledTimes(1);
  });

  it("concurrent calls release stock exactly once", async () => {
    seed("s1");
    await Promise.all([
      expirePaynetSession("s1", { now: NOW }),
      expirePaynetSession({ _id: "s1" }, { now: NOW }),
      expireDuePaynetSessions({ now: NOW }),
    ]);
    expect(releaseReservedStock).toHaveBeenCalledTimes(1);
  });

  it("does not touch sessions that are not yet expired", async () => {
    seed("s1", { expiresAt: FUTURE });
    const result = await expirePaynetSession("s1", { now: NOW });
    expect(result.expired).toBe(false);
    expect(store.get("s1").status).toBe("pending");
    expect(releaseReservedStock).not.toHaveBeenCalled();
  });

  it("does not touch non-pending sessions (e.g. callback_received)", async () => {
    seed("s1", { status: "callback_received" });
    const result = await expirePaynetSession("s1", { now: NOW });
    expect(result.expired).toBe(false);
    expect(store.get("s1").stockReservation.state).toBe("reserved");
    expect(releaseReservedStock).not.toHaveBeenCalled();
  });

  it("expires sessions without reservation without calling stock release", async () => {
    seed("s1", { stockReservation: { state: "none", entries: [] } });
    const result = await expirePaynetSession("s1", { now: NOW });
    expect(result).toEqual({ expired: true, released: false });
    expect(releaseReservedStock).not.toHaveBeenCalled();
  });
});

describe("expireDuePaynetSessions", () => {
  it("expires only due pending sessions and honours the extra filter", async () => {
    seed("a");
    seed("b");
    seed("c", { expiresAt: FUTURE });

    const stats = await expireDuePaynetSessions({ now: NOW, filter: { fingerprintKey: "fp-a" } });
    expect(stats).toMatchObject({ scanned: 1, expired: 1, released: 1, failed: 0 });
    expect(store.get("a").status).toBe("expired");
    expect(store.get("b").status).toBe("pending");

    const rest = await expireDuePaynetSessions({ now: NOW });
    expect(rest).toMatchObject({ scanned: 1, expired: 1 });
    expect(store.get("b").status).toBe("expired");
    expect(store.get("c").status).toBe("pending");
    expect(releaseReservedStock).toHaveBeenCalledTimes(2);
  });
});

describe("releasePaynetSessionReservation", () => {
  it("does nothing for committed reservations", async () => {
    seed("s1", { status: "success", stockReservation: { state: "committed", entries: ENTRIES } });
    const result = await releasePaynetSessionReservation("s1", { now: NOW });
    expect(result.released).toBe(false);
    expect(store.get("s1").stockReservation.state).toBe("committed");
    expect(releaseReservedStock).not.toHaveBeenCalled();
  });
});

describe("releaseLeakedPaynetReservations", () => {
  beforeEach(() => {
    seed("leak-expired", { status: "expired", fingerprintKey: null });
    seed("leak-failed", { status: "failed", fingerprintKey: null });
    seed("review", { status: "manual_review", fingerprintKey: null });
    seed("callback", { status: "callback_received", fingerprintKey: null });
    seed("ok", { status: "expired", stockReservation: { state: "released", entries: ENTRIES } });
  });

  it("is dry-run by default and changes nothing", async () => {
    const report = await releaseLeakedPaynetReservations();
    expect(report.dryRun).toBe(true);
    expect(report.candidates.map((c) => c.id).sort()).toEqual(["leak-expired", "leak-failed"]);
    expect(report.released).toBe(0);
    expect(store.get("leak-expired").stockReservation.state).toBe("reserved");
    expect(releaseReservedStock).not.toHaveBeenCalled();
  });

  it("releases only expired/failed leaks when applied, once", async () => {
    const report = await releaseLeakedPaynetReservations({ dryRun: false, now: NOW });
    expect(report).toMatchObject({ dryRun: false, released: 2, skipped: 0, failed: 0 });
    expect(store.get("leak-expired").stockReservation.state).toBe("released");
    expect(store.get("leak-failed").stockReservation.state).toBe("released");
    expect(store.get("review").stockReservation.state).toBe("reserved");
    expect(store.get("callback").stockReservation.state).toBe("reserved");
    expect(releaseReservedStock).toHaveBeenCalledTimes(2);

    const second = await releaseLeakedPaynetReservations({ dryRun: false, now: NOW });
    expect(second.candidates).toHaveLength(0);
    expect(releaseReservedStock).toHaveBeenCalledTimes(2);
  });
});
