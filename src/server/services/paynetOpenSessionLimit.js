import { ipBucket } from "../utils/clientIp.js";

// Every pending Paynet session holds stock. These caps stop one customer or
// one script from reserving the whole stock, without blocking real customers
// who edit their checkout or share a public IP (mobile CGNAT, offices).
//   - per customer (account or guest e-mail): open sessions within the TTL
//   - per IP (IPv6 by /64): sessions started in the last few minutes (burst)
// Older sessions are never closed here: the customer may still pay on them.

export const OPEN_SESSION_LIMIT_MESSAGE =
  "Çok fazla açık ödeme oturumu var. Lütfen mevcut ödemenizi tamamlayın veya birkaç dakika sonra tekrar deneyin.";

export const IP_BURST_WINDOW_MS = 10 * 60 * 1000;

function readLimit(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 1 ? Math.floor(number) : fallback;
}

export function openSessionLimits(env = process.env) {
  return {
    perCustomer: readLimit(env.PAYNET_MAX_OPEN_SESSIONS_PER_CUSTOMER, 5),
    perIp: readLimit(env.PAYNET_MAX_OPEN_SESSIONS_PER_IP, 10),
  };
}

/** Owner filter for a session: the account, else the guest e-mail. */
export function sessionOwnerFilter({ userId = null, guestEmail = "" } = {}) {
  if (userId) return { user: userId };
  const email = String(guestEmail || "").trim().toLowerCase();
  return email ? { user: null, "customer.email": email } : null;
}

/**
 * Throws a 429 error when the caller already holds too many open sessions.
 * `Model` is the PaynetSession model (injected for tests).
 */
export async function assertOpenSessionCapacity({
  Model,
  now = new Date(),
  userId = null,
  guestEmail = "",
  ip = "",
  env = process.env,
}) {
  const limits = openSessionLimits(env);
  const open = { status: "pending", order: null, expiresAt: { $gt: now } };

  const owner = sessionOwnerFilter({ userId, guestEmail });
  if (owner) {
    const count = await Model.countDocuments({ ...open, ...owner });
    if (count >= limits.perCustomer) throw limitError("customer");
  }

  const bucket = ipBucket(ip);
  if (bucket) {
    const count = await Model.countDocuments({
      ...open,
      ipBucket: bucket,
      createdAt: { $gt: new Date(now.getTime() - IP_BURST_WINDOW_MS) },
    });
    if (count >= limits.perIp) throw limitError("ip");
  }
}

function limitError(scope) {
  return Object.assign(new Error(OPEN_SESSION_LIMIT_MESSAGE), {
    status: 429,
    statusCode: 429,
    openSessionLimit: scope,
  });
}
