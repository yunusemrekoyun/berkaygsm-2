import mongoose from "mongoose";
import { BROWSER_FAMILIES, VISIT_RETENTION_DAYS } from "../utils/visitPrivacy.js";

const SOURCE_ENUM = [
  "direct",
  "organic",
  "social",
  "referral",
  "paid",
  "email",
  "internal",
  "other",
];

const DEVICE_ENUM = ["mobile", "tablet", "desktop"];

const VisitEventSchema = new mongoose.Schema(
  {
    sessionId: {
      type: String,
      required: true,
      trim: true,
      maxlength: 160,
    },
    visitorId: {
      type: String,
      default: "",
      trim: true,
      maxlength: 160,
    },
    isEntry: { type: Boolean, default: false },
    path: {
      type: String,
      required: true,
      trim: true,
      maxlength: 260,
    },
    query: { type: String, default: "", trim: true, maxlength: 400 },
    referrer: { type: String, default: "", trim: true, maxlength: 600 },
    utmSource: { type: String, default: "", trim: true, maxlength: 160 },
    utmMedium: { type: String, default: "", trim: true, maxlength: 160 },
    utmCampaign: { type: String, default: "", trim: true, maxlength: 220 },
    utmTerm: { type: String, default: "", trim: true, maxlength: 220 },
    utmContent: { type: String, default: "", trim: true, maxlength: 220 },
    clickId: { type: String, default: "", trim: true, maxlength: 220 },
    clickIdType: { type: String, default: "", trim: true, maxlength: 64 },
    firstTouchSource: { type: String, default: "", trim: true, maxlength: 64 },
    firstTouchMedium: { type: String, default: "", trim: true, maxlength: 160 },
    firstTouchCampaign: { type: String, default: "", trim: true, maxlength: 220 },
    lastTouchSource: { type: String, default: "", trim: true, maxlength: 64 },
    lastTouchMedium: { type: String, default: "", trim: true, maxlength: 160 },
    lastTouchCampaign: { type: String, default: "", trim: true, maxlength: 220 },
    source: {
      type: String,
      enum: SOURCE_ENUM,
      default: "direct",
    },
    device: {
      type: String,
      enum: DEVICE_ENUM,
      default: "desktop",
    },
    browser: { type: String, enum: BROWSER_FAMILIES, default: "other" },
    country: { type: String, default: "", trim: true, maxlength: 80 },
    // Truncated network address only (IPv4 /24, IPv6 /48), see visitPrivacy.js.
    ip: { type: String, default: "", trim: true, maxlength: 64 },
    host: { type: String, default: "", trim: true, maxlength: 160 },
    // sha1(sessionId, path, 4 s bucket): a unique index rejects double hits
    // without a read before every insert.
    dedupeKey: { type: String },
  },
  { timestamps: true }
);

// Every analytics/dashboard query is a createdAt range scan (optionally with
// isEntry). The createdAt index doubles as the retention TTL.
VisitEventSchema.index(
  { createdAt: 1 },
  { expireAfterSeconds: VISIT_RETENTION_DAYS * 24 * 60 * 60, name: "visit_retention_ttl" }
);
VisitEventSchema.index({ isEntry: 1, createdAt: 1 }, { name: "visit_entry_createdAt" });
VisitEventSchema.index(
  { dedupeKey: 1 },
  {
    name: "visit_dedupe_unique",
    unique: true,
    partialFilterExpression: { dedupeKey: { $type: "string" } },
  }
);

export const VISIT_EVENT_INDEX_NAMES = [
  "_id_",
  "visit_retention_ttl",
  "visit_entry_createdAt",
  "visit_dedupe_unique",
];

export default mongoose.models["VisitEvent"] ||
  mongoose.model("VisitEvent", VisitEventSchema);
