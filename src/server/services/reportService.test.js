import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./alertService.js", () => ({ notifyAlert: vi.fn(async () => true) }));

const {
  BOT_USER_AGENT_PATTERN,
  buildMonthlyReportData,
  getReportRecipients,
  isValidPeriod,
  periodLabel,
  periodRange,
  reportPeriodFor,
  runMonthlyReport,
  salesPipeline,
  shiftPeriod,
  visitsPipeline,
  firstTimeCustomersPipeline,
} = await import("./reportService.js");
const { buildMonthlyReportEmail, formatChange } = await import("./mail/monthlyReport.js");
const { notifyAlert } = await import("./alertService.js");
const { isCronAuthorized } = await import("../utils/cronAuth.js");

// ─── fakes ───────────────────────────────────────────────────────────────────

function fakeModels({ current = {}, previous = {} } = {}) {
  const novemberStart = periodRange("2026-11").start.getTime();
  const isCurrent = (pipeline) => pipeline[0].$match.createdAt.$gte.getTime() === novemberStart;
  const runs = new Map();

  return {
    runs,
    Order: {
      aggregate: vi.fn(async (pipeline) => {
        if (pipeline.some((stage) => stage.$count)) {
          const first = pipeline[2].$match.firstOrderAt.$gte.getTime() === novemberStart ? current : previous;
          return first.firstTime ? [{ customers: first.firstTime }] : [];
        }
        const src = isCurrent(pipeline) ? current : previous;
        if (pipeline.some((stage) => stage.$unwind)) return src.products || [];
        return src.sales ? [src.sales] : [];
      }),
    },
    User: {
      countDocuments: vi.fn(async (filter) =>
        filter.createdAt.$gte.getTime() === novemberStart ? current.users || 0 : previous.users || 0
      ),
    },
    VisitEvent: {
      aggregate: vi.fn(async (pipeline) => {
        const src = isCurrent(pipeline) ? current : previous;
        if (pipeline[0].$match.path) return src.pages || [];
        return src.visits ? [src.visits] : [];
      }),
    },
    Product: {
      find: vi.fn(() => ({
        select: () => ({ lean: async () => [{ slug: "seffaf-kilif", name: "Şeffaf Kılıf" }] }),
      })),
    },
    MonthlyReportRun: {
      findOne: vi.fn((filter) => ({ lean: async () => (runs.has(filter.period) ? { ...runs.get(filter.period) } : null) })),
      create: vi.fn(async (doc) => {
        if (runs.has(doc.period)) throw Object.assign(new Error("dup"), { code: 11000 });
        runs.set(doc.period, { ...doc });
        return doc;
      }),
      findOneAndUpdate: vi.fn((filter, update) => ({
        lean: async () => {
          const run = runs.get(filter.period);
          if (!run || run.state !== filter.state || run.startedAt !== filter.startedAt) return null;
          Object.assign(run, update.$set);
          run.attempts = (run.attempts || 0) + 1;
          return { ...run };
        },
      })),
      updateOne: vi.fn(async (filter, update) => {
        Object.assign(runs.get(filter.period), update.$set);
      }),
    },
  };
}

const novemberData = {
  current: {
    sales: { orders: 12, revenue: 3600 },
    products: [{ _id: "Şeffaf Kılıf", quantity: 9, revenue: 1350 }],
    users: 4,
    firstTime: 7,
    visits: { sessions: 800, visitors: 600, pageViews: 2400 },
    pages: [{ _id: "/product/seffaf-kilif", views: 120 }, { _id: "/product/eski-urun", views: 7 }],
  },
  previous: {
    sales: { orders: 10, revenue: 4000 },
    users: 2,
    firstTime: 5,
    visits: { sessions: 500, visitors: 400, pageViews: 1500 },
  },
};

// 1 December 2026, 09:00 Istanbul.
const DEC_1_0900 = new Date("2026-12-01T06:00:00Z");

describe("periods (Europe/Istanbul)", () => {
  it("reports the previous calendar month", () => {
    expect(reportPeriodFor(DEC_1_0900)).toBe("2026-11");
    // 31 Dec 22:30 UTC is already 1 January in Istanbul.
    expect(reportPeriodFor(new Date("2026-12-31T22:30:00Z"))).toBe("2026-12");
    expect(reportPeriodFor(new Date("2027-01-15T12:00:00Z"))).toBe("2026-12");
  });

  it("builds month ranges at Istanbul midnight", () => {
    const { start, end } = periodRange("2026-11");
    expect(start.toISOString()).toBe("2026-10-31T21:00:00.000Z");
    expect(end.toISOString()).toBe("2026-11-30T21:00:00.000Z");
    expect(shiftPeriod("2026-01", -1)).toBe("2025-12");
    expect(shiftPeriod("2026-12", 1)).toBe("2027-01");
    expect(periodLabel("2026-11")).toBe("Kasım 2026");
    expect(isValidPeriod("2026-13")).toBe(false);
    expect(isValidPeriod("2026-02")).toBe(true);
  });

  it("only counts paid orders of at least 5 TL and drops bot visits", () => {
    const match = salesPipeline(periodRange("2026-11"))[0].$match;
    expect(match.status.$in).toEqual(["paid", "shipped", "completed"]);
    expect(match.total).toEqual({ $gte: 5 });
    const visitMatch = visitsPipeline(periodRange("2026-11"))[0].$match;
    const firstTime = firstTimeCustomersPipeline(periodRange("2026-11"));
    expect(firstTime[0].$match).toMatchObject({ total: { $gte: 5 }, createdAt: { $lt: periodRange("2026-11").end } });
    expect(firstTime[2].$match.firstOrderAt.$gte).toEqual(periodRange("2026-11").start);
    expect(visitMatch.userAgent.$not).toBe(BOT_USER_AGENT_PATTERN);
    expect(BOT_USER_AGENT_PATTERN.test("Mozilla/5.0 (compatible; Googlebot/2.1)")).toBe(true);
    expect(BOT_USER_AGENT_PATTERN.test("HeadlessChrome/120")).toBe(true);
    expect(BOT_USER_AGENT_PATTERN.test("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Safari/604.1")).toBe(false);
  });
});

describe("monthly report data and mail", () => {
  it("collects the month and the month before", async () => {
    const data = await buildMonthlyReportData("2026-11", { models: fakeModels(novemberData) });
    expect(data.periodLabel).toBe("Kasım 2026");
    expect(data.previousLabel).toBe("Ekim 2026");
    expect(data.sales).toEqual({ orders: 12, revenue: 3600, averageOrder: 300 });
    expect(data.previousSales.orders).toBe(10);
    expect(data.customers).toEqual({
      newUsers: 4,
      previousNewUsers: 2,
      firstTimeBuyers: 7,
      previousFirstTimeBuyers: 5,
    });
    expect(data.visits.sessions).toBe(800);
    expect(data.topProductPages).toEqual([
      { path: "/product/seffaf-kilif", name: "Şeffaf Kılıf", views: 120 },
      { path: "/product/eski-urun", name: "", views: 7 },
    ]);
    expect(data.searchConsole).toBeNull();
  });

  it("renders a Turkish CepLife mail; the Search Console part only with data", async () => {
    const data = await buildMonthlyReportData("2026-11", { models: fakeModels(novemberData) });
    const mail = buildMonthlyReportEmail(data);
    expect(mail.subject).toBe("CepLife Kasım 2026 aylık raporu");
    expect(mail.html).toContain("Ödenen sipariş");
    expect(mail.html).toContain("Şeffaf Kılıf");
    expect(mail.html).toContain("+%20"); // orders 10 -> 12
    expect(mail.html).toContain("-%10"); // revenue 4000 -> 3600
    expect(mail.html).toContain("/product/eski-urun");
    expect(mail.html).toContain("İlk kez alışveriş yapan müşteri");
    expect(mail.html).toContain("+%40"); // first-time buyers 5 -> 7
    expect(mail.html).not.toContain("Google arama");
    expect(mail.html).not.toMatch(/Berkay/i);

    const withSearch = buildMonthlyReportEmail({
      ...data,
      searchConsole: { impressions: 5400, clicks: 210, averagePosition: 18.24 },
    });
    expect(withSearch.html).toContain("Google arama görünürlüğü");
    expect(withSearch.html).toContain("18.2");
  });

  it("handles an empty month", async () => {
    const data = await buildMonthlyReportData("2026-11", { models: fakeModels() });
    const mail = buildMonthlyReportEmail(data);
    expect(mail.html).toContain("Bu ay satış yok.");
    expect(formatChange(0, 0)).toBe("");
    expect(formatChange(5, 0)).toBe("önceki ay yoktu");
    expect(formatChange(5, 5)).toBe("değişmedi");
  });
});

describe("runMonthlyReport", () => {
  const env = { MAIL_ADMIN_INBOX: "shop@example.com", REPORT_EMAIL_CC: "dev@example.com" };
  beforeEach(() => notifyAlert.mockClear());

  it("sends once per month unless forced", async () => {
    const models = fakeModels(novemberData);
    const sendEmailImpl = vi.fn(async () => ({ ok: true }));
    const deps = { models, sendEmailImpl, env, now: DEC_1_0900 };

    await expect(runMonthlyReport(deps)).resolves.toEqual({ status: "sent", period: "2026-11" });
    const mail = sendEmailImpl.mock.calls[0][0];
    expect(mail.to).toBe("shop@example.com");
    expect(mail.cc).toBe("dev@example.com");
    expect(mail.subject).toContain("Kasım 2026");

    await expect(runMonthlyReport(deps)).resolves.toMatchObject({ status: "skipped", reason: "already-sent" });
    expect(sendEmailImpl).toHaveBeenCalledTimes(1);

    await expect(runMonthlyReport({ ...deps, force: true })).resolves.toMatchObject({ status: "sent" });
    expect(sendEmailImpl).toHaveBeenCalledTimes(2);
    expect(models.runs.get("2026-11")).toMatchObject({ state: "sent", attempts: 2 });
  });

  it("allows a retry after a failed send and alerts the developer", async () => {
    const models = fakeModels(novemberData);
    const sendEmailImpl = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, error: "smtp down" })
      .mockResolvedValueOnce({ ok: true });
    const deps = { models, sendEmailImpl, env, now: DEC_1_0900 };

    await expect(runMonthlyReport(deps)).resolves.toMatchObject({ status: "failed", reason: "smtp down" });
    expect(models.runs.get("2026-11").state).toBe("failed");
    expect(notifyAlert).toHaveBeenCalledTimes(1);

    await expect(runMonthlyReport(deps)).resolves.toMatchObject({ status: "sent" });
  });

  it("alerts only on the first failed try of a month", async () => {
    const models = fakeModels(novemberData);
    const sendEmailImpl = vi.fn(async () => ({ ok: false, error: "smtp down" }));
    const deps = { models, sendEmailImpl, env, now: DEC_1_0900 };

    for (let i = 0; i < 4; i += 1) {
      await expect(runMonthlyReport(deps)).resolves.toMatchObject({ status: "failed" });
    }
    expect(sendEmailImpl).toHaveBeenCalledTimes(4);
    expect(models.runs.get("2026-11").attempts).toBe(4);
    expect(notifyAlert).toHaveBeenCalledTimes(1);
  });

  it("does not send while another run is in progress", async () => {
    const models = fakeModels(novemberData);
    models.runs.set("2026-11", { period: "2026-11", state: "sending", startedAt: new Date(DEC_1_0900.getTime() - 60_000) });
    const sendEmailImpl = vi.fn(async () => ({ ok: true }));
    await expect(runMonthlyReport({ models, sendEmailImpl, env, now: DEC_1_0900, force: true })).resolves.toMatchObject({
      status: "skipped",
      reason: "in-progress",
    });
    expect(sendEmailImpl).not.toHaveBeenCalled();
  });

  it("previews without sending or recording", async () => {
    const models = fakeModels(novemberData);
    const sendEmailImpl = vi.fn();
    const result = await runMonthlyReport({ models, sendEmailImpl, env, now: DEC_1_0900, preview: true });
    expect(result.status).toBe("preview");
    expect(result.mail.html).toContain("Kasım 2026");
    expect(sendEmailImpl).not.toHaveBeenCalled();
    expect(models.runs.size).toBe(0);
  });

  it("rejects an invalid period", async () => {
    await expect(runMonthlyReport({ period: "2026-1", models: fakeModels(), env })).rejects.toMatchObject({ status: 400 });
  });

  it("drops the cc when it equals the shop inbox", () => {
    expect(getReportRecipients({ MAIL_ADMIN_INBOX: "a@x.com", REPORT_EMAIL_CC: "a@x.com" })).toEqual({ to: "a@x.com", cc: "" });
  });
});

describe("cron auth", () => {
  it("fails closed and accepts only the right bearer token", () => {
    expect(isCronAuthorized("Bearer anything", {})).toBe(false);
    expect(isCronAuthorized("", { CRON_SECRET: "s3cret" })).toBe(false);
    expect(isCronAuthorized("Bearer wrong", { CRON_SECRET: "s3cret" })).toBe(false);
    expect(isCronAuthorized("Bearer s3cret", { CRON_SECRET: "s3cret" })).toBe(true);
    expect(isCronAuthorized("Bearer mng", { MNG_CRON_SECRET: "mng" })).toBe(true);
    expect(isCronAuthorized("Bearer mng", { CRON_SECRET: "main", MNG_CRON_SECRET: "mng" })).toBe(false);
  });
});
