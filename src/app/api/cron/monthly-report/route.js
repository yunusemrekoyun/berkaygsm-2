/**
 * GET /api/cron/monthly-report
 *
 * Sends the previous month's report to the shop (MAIL_ADMIN_INBOX, cc
 * REPORT_EMAIL_CC). Called by the host timer on the 1st of each month.
 * Authorization: Bearer <CRON_SECRET> (falls back to MNG_CRON_SECRET).
 *
 * Query:
 *   preview=1        return the HTML, send nothing
 *   force=1          send again even if this month was already sent
 *   period=YYYY-MM   report another month (default: previous month)
 */
import { NextResponse } from "next/server";
import { connectDB } from "../../../../server/config/db.js";
import { runMonthlyReport } from "../../../../server/services/reportService.js";
import { isCronAuthorized } from "../../../../server/utils/cronAuth.js";
import { reportServerError } from "../../../../server/errorReporter.js";

// systemd retries a failed run for up to StartLimitIntervalSec=4h and sends
// its own OnFailure mail after the last try; one app alert covers the rest.
const MONTHLY_REPORT_ALERT_WINDOW_MS = 5 * 60 * 60 * 1000;

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function flag(params, name) {
  const value = params.get(name);
  return value === "1" || value === "true";
}

export async function GET(request) {
  if (!isCronAuthorized(request.headers.get("authorization"))) {
    return NextResponse.json({ error: "Yetkisiz" }, { status: 401 });
  }

  const params = new URL(request.url).searchParams;
  const period = params.get("period") || null;

  try {
    await connectDB();
    const result = await runMonthlyReport({
      period,
      force: flag(params, "force"),
      preview: flag(params, "preview"),
    });

    if (result.status === "preview") {
      return new NextResponse(result.mail.html, {
        status: 200,
        headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
      });
    }
    const status = result.status === "failed" ? 500 : 200;
    return NextResponse.json(result, { status });
  } catch (error) {
    if (error?.status === 400) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    reportServerError(error, {
      method: "GET",
      route: "/cron/monthly-report",
      path: "/api/cron/monthly-report",
      status: 500,
      dedupeWindowMs: MONTHLY_REPORT_ALERT_WINDOW_MS,
    });
    return NextResponse.json({ error: "Rapor oluşturulamadı" }, { status: 500 });
  }
}
