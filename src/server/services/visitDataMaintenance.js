import VisitEvent, { VISIT_EVENT_INDEX_NAMES } from "../models/VisitEvent.js";
import { anonymizeIp, detectBrowserFamily } from "../utils/visitPrivacy.js";

/**
 * One-off clean-up for visit records written before data minimisation:
 * - drops the old single-field / dedupe indexes the schema no longer declares,
 * - truncates stored IPs, replaces the raw user agent with a browser family.
 * Used by ops/maintenance/anonymize-visit-events.mjs (dry-run by default).
 */

export function planVisitIndexCleanup(existingIndexes = []) {
  const keep = new Set(VISIT_EVENT_INDEX_NAMES);
  const names = existingIndexes.map((index) => index?.name).filter(Boolean);
  return {
    drop: names.filter((name) => !keep.has(name)),
    missing: VISIT_EVENT_INDEX_NAMES.filter((name) => !names.includes(name)),
  };
}

/** $set/$unset for one legacy document, or null when it is already clean. */
export function buildVisitAnonymizeUpdate(doc = {}) {
  const hasUserAgent = Object.prototype.hasOwnProperty.call(doc, "userAgent");
  const ip = anonymizeIp(doc.ip);
  const ipChanged = (doc.ip || "") !== ip;
  if (!hasUserAgent && !ipChanged) return null;

  const update = { $set: {} };
  if (ipChanged) update.$set.ip = ip;
  if (hasUserAgent) {
    if (!doc.browser) update.$set.browser = detectBrowserFamily(doc.userAgent);
    update.$unset = { userAgent: "" };
  }
  if (!Object.keys(update.$set).length) delete update.$set;
  return update;
}

export async function cleanupVisitIndexes({ dryRun = true, collection = VisitEvent.collection } = {}) {
  const existing = await collection.indexes();
  const plan = planVisitIndexCleanup(existing);
  if (!dryRun) {
    for (const name of plan.drop) {
      await collection.dropIndex(name);
    }
    await VisitEvent.createIndexes();
  }
  return plan;
}

export async function anonymizeLegacyVisits({
  dryRun = true,
  batchSize = 1000,
  collection = VisitEvent.collection,
} = {}) {
  const filter = { userAgent: { $exists: true } };
  const report = { dryRun, matched: 0, updated: 0 };
  const cursor = collection
    .find(filter, { projection: { _id: 1, ip: 1, userAgent: 1, browser: 1 } })
    .batchSize(batchSize);

  let ops = [];
  const flush = async () => {
    if (!ops.length) return;
    if (!dryRun) {
      const result = await collection.bulkWrite(ops, { ordered: false });
      report.updated += Number(result?.modifiedCount || 0);
    }
    ops = [];
  };

  for await (const doc of cursor) {
    const update = buildVisitAnonymizeUpdate(doc);
    if (!update) continue;
    report.matched += 1;
    ops.push({ updateOne: { filter: { _id: doc._id }, update } });
    if (ops.length >= batchSize) await flush();
  }
  await flush();
  return report;
}
