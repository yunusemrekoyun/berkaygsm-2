// Monthly report for the shop owner (plan L0): sales, customers and visits of
// the previous calendar month in Europe/Istanbul, compared with the month
// before. Sent once per month by GET /api/cron/monthly-report.
import Order from "../models/Order.js";
import User from "../models/User.js";
import VisitEvent from "../models/VisitEvent.js";
import Product from "../models/Product.js";
import MonthlyReportRun from "../models/MonthlyReportRun.js";
import { sendEmail } from "./emailService.js";
import { notifyAlert } from "./alertService.js";
import { buildMonthlyReportEmail } from "./mail/monthlyReport.js";
import { OFFICIAL_SUPPORT_EMAIL } from "../../config/siteContact.js";
import { logger } from "../utils/logger.js";

// Turkey has used UTC+3 all year since 2016.
const ISTANBUL_OFFSET = "+03:00";
export const PAID_ORDER_STATUSES = Object.freeze(["paid", "shipped", "completed"]);
// Orders below this total are test payments (1 TL trials) and are not counted.
export const MIN_ORDER_TOTAL = 5;
// Client-side tracker, so real crawlers rarely appear; this drops headless
// browsers and the crawlers that do run scripts.
export const BOT_USER_AGENT_PATTERN =
  /bot|crawl|spider|slurp|headless|lighthouse|pagespeed|preview|facebookexternalhit|python|curl|wget/i;
const STALE_SENDING_MS = 15 * 60 * 1000;
const TOP_LIMIT = 5;

const MONTH_NAMES = [
  "Ocak",
  "Şubat",
  "Mart",
  "Nisan",
  "Mayıs",
  "Haziran",
  "Temmuz",
  "Ağustos",
  "Eylül",
  "Ekim",
  "Kasım",
  "Aralık",
];

function pad(n) {
  return String(n).padStart(2, "0");
}

/** "2026-11" for the calendar month (Europe/Istanbul) of the given instant. */
export function istanbulPeriodOf(date) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Istanbul",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(new Date(date));
  const year = parts.find((p) => p.type === "year").value;
  const month = parts.find((p) => p.type === "month").value;
  return `${year}-${month}`;
}

export function shiftPeriod(period, months) {
  const [y, m] = period.split("-").map(Number);
  const index = y * 12 + (m - 1) + months;
  return `${Math.floor(index / 12)}-${pad((index % 12) + 1)}`;
}

export function isValidPeriod(period) {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(String(period || ""));
}

/** [start, end) of a month in Europe/Istanbul as UTC instants. */
export function periodRange(period) {
  const next = shiftPeriod(period, 1);
  return {
    start: new Date(`${period}-01T00:00:00${ISTANBUL_OFFSET}`),
    end: new Date(`${next}-01T00:00:00${ISTANBUL_OFFSET}`),
  };
}

export function periodLabel(period) {
  const [y, m] = period.split("-").map(Number);
  return `${MONTH_NAMES[m - 1]} ${y}`;
}

/** The month a report sent at `now` covers: the previous calendar month. */
export function reportPeriodFor(now = new Date()) {
  return shiftPeriod(istanbulPeriodOf(now), -1);
}

// ─── pipelines ───────────────────────────────────────────────────────────────

function paidOrderMatch({ start, end }) {
  return {
    createdAt: { $gte: start, $lt: end },
    status: { $in: [...PAID_ORDER_STATUSES] },
    total: { $gte: MIN_ORDER_TOTAL },
  };
}

export function salesPipeline(range) {
  return [
    { $match: paidOrderMatch(range) },
    { $group: { _id: null, orders: { $sum: 1 }, revenue: { $sum: { $ifNull: ["$total", 0] } } } },
  ];
}

export function topProductsPipeline(range) {
  return [
    { $match: paidOrderMatch(range) },
    { $unwind: "$items" },
    {
      $group: {
        _id: "$items.name",
        quantity: { $sum: { $ifNull: ["$items.qty", 1] } },
        revenue: {
          $sum: { $multiply: [{ $ifNull: ["$items.unitPrice", 0] }, { $ifNull: ["$items.qty", 1] }] },
        },
      },
    },
    { $sort: { quantity: -1, revenue: -1 } },
    { $limit: TOP_LIMIT },
  ];
}

/**
 * Customers (registered or guest, by order e-mail) whose first paid order
 * falls in the range. Only orders before range.end are looked at.
 */
export function firstTimeCustomersPipeline({ start, end }) {
  return [
    {
      $match: {
        status: { $in: [...PAID_ORDER_STATUSES] },
        total: { $gte: MIN_ORDER_TOTAL },
        createdAt: { $lt: end },
        "customer.email": { $nin: ["", null] },
      },
    },
    { $group: { _id: { $toLower: { $trim: { input: "$customer.email" } } }, firstOrderAt: { $min: "$createdAt" } } },
    { $match: { firstOrderAt: { $gte: start } } },
    { $count: "customers" },
  ];
}

function humanVisitMatch({ start, end }) {
  return {
    createdAt: { $gte: start, $lt: end },
    userAgent: { $not: BOT_USER_AGENT_PATTERN },
  };
}

export function visitsPipeline(range) {
  return [
    { $match: humanVisitMatch(range) },
    {
      $group: {
        _id: null,
        pageViews: { $sum: 1 },
        sessions: { $addToSet: "$sessionId" },
        visitors: {
          $addToSet: {
            $cond: [{ $gt: [{ $strLenCP: { $ifNull: ["$visitorId", ""] } }, 0] }, "$visitorId", "$sessionId"],
          },
        },
      },
    },
    {
      $project: {
        _id: 0,
        pageViews: 1,
        sessions: { $size: "$sessions" },
        visitors: { $size: "$visitors" },
      },
    },
  ];
}

export function topProductPagesPipeline(range) {
  return [
    { $match: { ...humanVisitMatch(range), path: { $regex: "^/product/[^/]+$" } } },
    { $group: { _id: "$path", views: { $sum: 1 } } },
    { $sort: { views: -1 } },
    { $limit: TOP_LIMIT },
  ];
}

// ─── data ────────────────────────────────────────────────────────────────────

const DEFAULT_MODELS = { Order, User, VisitEvent, Product, MonthlyReportRun };

function salesFromRows(rows) {
  const row = rows?.[0] || {};
  const orders = Number(row.orders) || 0;
  const revenue = Number(row.revenue) || 0;
  return { orders, revenue, averageOrder: orders ? revenue / orders : 0 };
}

function visitsFromRows(rows) {
  const row = rows?.[0] || {};
  return {
    sessions: Number(row.sessions) || 0,
    visitors: Number(row.visitors) || 0,
    pageViews: Number(row.pageViews) || 0,
  };
}

function slugFromPath(path) {
  const raw = String(path || "").replace(/^\/product\//, "");
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

async function productNamesBySlug(Product, paths) {
  const slugs = paths.map(slugFromPath);
  if (!slugs.length) return new Map();
  const products = await Product.find({ slug: { $in: slugs } }).select("slug name").lean();
  return new Map(products.map((p) => [p.slug, p.name]));
}

function userMatch({ start, end }) {
  return { createdAt: { $gte: start, $lt: end }, role: { $ne: "admin" }, isDeleted: { $ne: true } };
}

/**
 * Collects the numbers for one month.
 * @param {string} period "YYYY-MM"
 * @param {{models?:object, searchConsole?:object|null}} [options]
 *   searchConsole: { impressions, clicks, averagePosition } when available
 *   (not connected yet; the section is only rendered when given).
 */
export async function buildMonthlyReportData(period, { models = DEFAULT_MODELS, searchConsole = null } = {}) {
  const previous = shiftPeriod(period, -1);
  const range = periodRange(period);
  const prevRange = periodRange(previous);

  const [
    salesRows,
    prevSalesRows,
    productRows,
    newUsers,
    prevNewUsers,
    visitRows,
    prevVisitRows,
    pageRows,
    firstTimeRows,
    prevFirstTimeRows,
  ] = await Promise.all([
      models.Order.aggregate(salesPipeline(range)),
      models.Order.aggregate(salesPipeline(prevRange)),
      models.Order.aggregate(topProductsPipeline(range)),
      models.User.countDocuments(userMatch(range)),
      models.User.countDocuments(userMatch(prevRange)),
      models.VisitEvent.aggregate(visitsPipeline(range)),
      models.VisitEvent.aggregate(visitsPipeline(prevRange)),
      models.VisitEvent.aggregate(topProductPagesPipeline(range)),
      models.Order.aggregate(firstTimeCustomersPipeline(range)),
      models.Order.aggregate(firstTimeCustomersPipeline(prevRange)),
    ]);

  let names = new Map();
  try {
    names = await productNamesBySlug(models.Product, (pageRows || []).map((row) => String(row._id)));
  } catch (error) {
    logger.warn({ err: error?.message }, "report: product names lookup failed");
  }

  return {
    period,
    periodLabel: periodLabel(period),
    previousLabel: periodLabel(previous),
    sales: salesFromRows(salesRows),
    previousSales: salesFromRows(prevSalesRows),
    topProducts: (productRows || []).map((row) => ({
      name: String(row._id || "Ürün"),
      quantity: Number(row.quantity) || 0,
      revenue: Number(row.revenue) || 0,
    })),
    customers: {
      newUsers: Number(newUsers) || 0,
      previousNewUsers: Number(prevNewUsers) || 0,
      firstTimeBuyers: Number(firstTimeRows?.[0]?.customers) || 0,
      previousFirstTimeBuyers: Number(prevFirstTimeRows?.[0]?.customers) || 0,
    },
    visits: visitsFromRows(visitRows),
    previousVisits: visitsFromRows(prevVisitRows),
    topProductPages: (pageRows || []).map((row) => {
      const path = String(row._id || "");
      return { path, name: names.get(slugFromPath(path)) || "", views: Number(row.views) || 0 };
    }),
    searchConsole: searchConsole || null,
  };
}

// ─── sending ─────────────────────────────────────────────────────────────────

export function getReportRecipients(env = process.env) {
  const to = String(env.MAIL_ADMIN_INBOX || OFFICIAL_SUPPORT_EMAIL || "").trim();
  const cc = String(env.REPORT_EMAIL_CC || "").trim();
  return { to, cc: cc && cc !== to ? cc : "" };
}

// Claims the month for sending. Returns { claimed, attempts, state }: attempts
// counts this try; state is the existing run state when it could not be claimed.
async function claimPeriod(Run, period, { force, now }) {
  const existing = await Run.findOne({ period }).lean();
  if (!existing) {
    try {
      await Run.create({ period, state: "sending", startedAt: now, attempts: 1 });
      return { claimed: true, attempts: 1 };
    } catch (error) {
      if (error?.code === 11000) return { claimed: false, state: "sending" };
      throw error;
    }
  }

  const sendingIsFresh =
    existing.state === "sending" && now.getTime() - new Date(existing.startedAt).getTime() < STALE_SENDING_MS;
  if (sendingIsFresh) return { claimed: false, state: "sending" };
  if (existing.state === "sent" && !force) return { claimed: false, state: "sent" };

  const updated = await Run.findOneAndUpdate(
    { period, state: existing.state, startedAt: existing.startedAt },
    { $set: { state: "sending", startedAt: now, lastError: "" }, $inc: { attempts: 1 } },
    { new: true }
  ).lean();
  return updated
    ? { claimed: true, attempts: Number(updated.attempts) || 1 }
    : { claimed: false, state: "sending" };
}

/**
 * Builds and sends the report for `period` (default: previous month).
 * - preview: returns the mail without sending or recording anything.
 * - force: sends again even if this month was already sent.
 *
 * @returns {Promise<{status:"sent"|"skipped"|"failed"|"preview", period:string, reason?:string, mail?:object}>}
 */
export async function runMonthlyReport({
  period = null,
  now = new Date(),
  force = false,
  preview = false,
  models = DEFAULT_MODELS,
  sendEmailImpl = sendEmail,
  env = process.env,
} = {}) {
  const target = period || reportPeriodFor(now);
  if (!isValidPeriod(target)) throw Object.assign(new Error("Geçersiz dönem"), { status: 400 });

  if (preview) {
    const data = await buildMonthlyReportData(target, { models });
    return { status: "preview", period: target, mail: buildMonthlyReportEmail(data) };
  }

  const { to, cc } = getReportRecipients(env);
  if (!to) return { status: "failed", period: target, reason: "no-recipient" };

  const claim = await claimPeriod(models.MonthlyReportRun, target, { force, now });
  if (!claim.claimed) {
    return { status: "skipped", period: target, reason: claim.state === "sent" ? "already-sent" : "in-progress" };
  }

  let result;
  try {
    const data = await buildMonthlyReportData(target, { models });
    const mail = buildMonthlyReportEmail(data);
    result = await sendEmailImpl({ to, cc: cc || undefined, ...mail });
  } catch (error) {
    result = { ok: false, error: error?.message || String(error) };
  }

  await models.MonthlyReportRun.updateOne(
    { period: target },
    {
      $set: result?.ok
        ? { state: "sent", sentAt: new Date(), lastError: "" }
        : { state: "failed", lastError: String(result?.error || (result?.skipped ? "mail-not-configured" : "send-failed")) },
    }
  );

  if (!result?.ok) {
    logger.error(
      { period: target, attempt: claim.attempts, err: result?.error || null },
      "report: monthly report not sent"
    );
    // Only the first failed try of a month mails; systemd retries and sends
    // its own failure mail (OnFailure=) after the last try.
    if ((claim.attempts || 1) <= 1) {
      void notifyAlert({
        level: "warning",
        title: "Aylık rapor gönderilemedi",
        details: { period: target, error: result?.error || null, attempt: claim.attempts || 1 },
        dedupeKey: `report:monthly:${target}`,
      });
    }
    return { status: "failed", period: target, reason: result?.error || "send-failed" };
  }
  logger.info({ period: target }, "report: monthly report sent");
  return { status: "sent", period: target };
}
