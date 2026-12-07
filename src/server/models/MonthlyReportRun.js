import mongoose from "mongoose";

// One row per reported month ("2026-11"): makes the monthly report e-mail
// idempotent when the cron call is retried.
const MonthlyReportRunSchema = new mongoose.Schema(
  {
    period: { type: String, required: true, unique: true, trim: true, maxlength: 7 },
    state: { type: String, enum: ["sending", "sent", "failed"], default: "sending" },
    startedAt: { type: Date, default: () => new Date() },
    sentAt: { type: Date, default: null },
    attempts: { type: Number, default: 0 },
    lastError: { type: String, default: "" },
  },
  { timestamps: true }
);

export default mongoose.models["MonthlyReportRun"] ||
  mongoose.model("MonthlyReportRun", MonthlyReportRunSchema);
