import { describe, expect, it, vi } from "vitest";
import {
  anonymizeLegacyVisits,
  buildVisitAnonymizeUpdate,
  planVisitIndexCleanup,
} from "./visitDataMaintenance.js";

describe("planVisitIndexCleanup", () => {
  it("drops legacy indexes and reports missing ones", () => {
    const plan = planVisitIndexCleanup([
      { name: "_id_" },
      { name: "sessionId_1" },
      { name: "createdAt_-1" },
      { name: "sessionId_1_path_1_createdAt_-1" },
      { name: "visit_entry_createdAt" },
    ]);
    expect(plan.drop).toEqual(["sessionId_1", "createdAt_-1", "sessionId_1_path_1_createdAt_-1"]);
    expect(plan.missing).toEqual(["visit_retention_ttl", "visit_dedupe_unique"]);
  });
});

describe("buildVisitAnonymizeUpdate", () => {
  it("truncates the ip and swaps the user agent for a browser family", () => {
    expect(
      buildVisitAnonymizeUpdate({
        ip: "85.105.12.201",
        userAgent: "Mozilla/5.0 (Windows NT 10.0) Chrome/120.0 Safari/537.36",
      })
    ).toEqual({
      $set: { ip: "85.105.12.0", browser: "chrome" },
      $unset: { userAgent: "" },
    });
  });

  it("is idempotent for clean records", () => {
    expect(buildVisitAnonymizeUpdate({ ip: "85.105.12.0", browser: "safari" })).toBeNull();
    expect(buildVisitAnonymizeUpdate({ ip: "", userAgent: "" })).toEqual({
      $set: { browser: "other" },
      $unset: { userAgent: "" },
    });
  });
});

describe("anonymizeLegacyVisits", () => {
  function fakeCollection(docs) {
    return {
      find: () => ({
        batchSize() {
          return this;
        },
        async *[Symbol.asyncIterator]() {
          yield* docs;
        },
      }),
      bulkWrite: vi.fn(async (ops) => ({ modifiedCount: ops.length })),
    };
  }

  const docs = [
    { _id: 1, ip: "1.2.3.4", userAgent: "x" },
    { _id: 2, ip: "1.2.3.0", userAgent: "Firefox/120.0" },
  ];

  it("writes nothing in dry-run", async () => {
    const collection = fakeCollection(docs);
    const report = await anonymizeLegacyVisits({ collection });
    expect(report).toEqual({ dryRun: true, matched: 2, updated: 0 });
    expect(collection.bulkWrite).not.toHaveBeenCalled();
  });

  it("bulk updates when applied", async () => {
    const collection = fakeCollection(docs);
    const report = await anonymizeLegacyVisits({ collection, dryRun: false, batchSize: 1 });
    expect(report.updated).toBe(2);
    expect(collection.bulkWrite).toHaveBeenCalledTimes(2);
  });
});
