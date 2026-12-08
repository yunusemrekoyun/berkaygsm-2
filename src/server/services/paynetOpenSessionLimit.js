import { ipBucket } from "../utils/clientIp.js";

// Every open Paynet session holds stock. These caps stop one customer or
// one script from reserving the whole stock, without blocking real customers
// who edit their checkout or share a public IP (mobile CGNAT, offices).
//   - per customer (account, or guest e-mail from the same IP bucket, so a
//     stranger cannot lock a guest out by using their e-mail): open sessions
//   - per IP (IPv6 by /64): sessions started in the last few minutes (burst)
// "Open" means pending within the TTL, or waiting for verification after an
// unverified success callback while it still holds its reservation.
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

/**
 * Owner filter for a session: the account, else the guest e-mail. The guest
 * e-mail is not verified, so it only counts sessions from the same IP bucket.
 */
export function sessionOwnerFilter({ userId = null, guestEmail = "", ip = "" } = {}) {
  if (userId) return { user: userId };
  const email = String(guestEmail || "").trim().toLowerCase();
  if (!email) return null;
  const bucket = ipBucket(ip);
  return bucket
    ? { user: null, "customer.email": email, ipBucket: bucket }
    : { user: null, "customer.email": email };
}

/** Sessions that still hold (or may hold) stock for a payment in progress. */
export function openSessionFilter(now = new Date()) {
  return {
    order: null,
    $or: [
      { status: "pending", expiresAt: { $gt: now } },
      { status: "callback_received", "stockReservation.state": "reserved" },
      // Parked without a Paynet-confirmed amount (e.g. a forged success
      // callback): still holds stock, so it keeps counting against the caps.
      {
        status: "manual_review",
        orphan: { $ne: true },
        "stockReservation.state": "reserved",
        "verification.paidAmount": null,
      },
    ],
  };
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
  const open = openSessionFilter(now);

  const owner = sessionOwnerFilter({ userId, guestEmail, ip });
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
