/**
 * Cron endpoint: MNG Kargo durum senkronizasyonu
 *
 * GET|POST /api/cron/mng-sync
 * Authorization: Bearer <CRON_SECRET>   (yoksa MNG_CRON_SECRET)
 *
 * Secret tanımlı değilse uç kapalıdır (503). Sunucudaki systemd zamanlayıcısı
 * (ops/cron) her 30 dakikada bir çağırır.
 */

import { NextResponse } from "next/server";
import { connectDB } from "../../../../server/config/db.js";
import { syncShippedOrders } from "../../../../server/services/orderShipmentService.js";
import { authorizeCronRequest } from "../../../../server/utils/cronAuth.js";
import { logger } from "../../../../server/utils/logger.js";
import { flushPendingStorefrontInvalidations } from "../../../../server/services/storefrontCache.js";

export const dynamic = "force-dynamic";

async function handle(request) {
  const auth = authorizeCronRequest(request.headers.get("authorization"));
  if (!auth.ok) {
    if (auth.reason === "not_configured") {
      logger.error("mng-sync: CRON_SECRET is not set; endpoint disabled");
      return NextResponse.json({ error: "Cron yapılandırılmamış" }, { status: 503 });
    }
    return NextResponse.json({ error: "Yetkisiz" }, { status: 401 });
  }

  // Expires catalog tags queued by background stock releases.
  flushPendingStorefrontInvalidations();

  try {
    await connectDB();
    const summary = await syncShippedOrders();
    logger.info(summary, "mng-sync: done");
    const status = summary.aborted === "config" || summary.aborted === "errors" ? 502 : 200;
    return NextResponse.json(summary, { status });
  } catch (error) {
    logger.error({ err: error?.message || String(error) }, "mng-sync: failed");
    return NextResponse.json({ error: "Senkron başarısız" }, { status: 500 });
  }
}

export const GET = handle;
export const POST = handle;
