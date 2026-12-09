import { checkDbHealth } from "../config/db.js";

/**
 * GET /api/health: 200 when the DB answers a ping, 503 otherwise.
 * The response is intentionally tiny and non-sensitive.
 */
export async function healthHandler(req, res) {
  const db = await checkDbHealth();
  res.setHeader("Cache-Control", "no-store");
  // A 503 here is the probe's answer, not a server fault: the host monitor and
  // the outside uptime check report outages (after repeated failures), and a
  // real disconnect has its own database alert. Keep it out of the 5xx alerts.
  if (!db.ok) res.expectedServerError = true;
  return res.status(db.ok ? 200 : 503).json({
    ok: db.ok,
    db: db.ok ? "up" : "down",
  });
}
