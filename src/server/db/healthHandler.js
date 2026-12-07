import { checkDbHealth } from "../config/db.js";

/**
 * GET /api/health: 200 when the DB answers a ping, 503 otherwise.
 * The response is intentionally tiny and non-sensitive.
 */
export async function healthHandler(req, res) {
  const db = await checkDbHealth();
  res.setHeader("Cache-Control", "no-store");
  return res.status(db.ok ? 200 : 503).json({
    ok: db.ok,
    db: db.ok ? "up" : "down",
  });
}
