import crypto from "crypto";
import RateLimitBucket from "./models/RateLimitBucket.js";
import { logger } from "./utils/logger.js";
import { notifyAlert } from "./services/alertService.js";
import { ipBucket } from "./utils/clientIp.js";

const memoryBuckets = new Map();

// Expired in-memory buckets are never accessed again (key includes window index),
// so they accumulate indefinitely. Sweep every 5 minutes to prevent OOM.
setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of memoryBuckets) {
    if (entry.expiresAt <= now) memoryBuckets.delete(key);
  }
}, 5 * 60 * 1000).unref();

const UNRESOLVED_IP_WARN_INTERVAL_MS = 10 * 60 * 1000;
let lastUnresolvedIpWarnAt = 0;

// When the client IP cannot be resolved (misconfigured proxy trust) every
// request lands in one shared bucket. Its limit is multiplied so a single
// client cannot lock everyone out, but limiting never switches off entirely
// (login, checkout and SMS endpoints stay protected). The misconfiguration is
// logged and alerted. See src/server/utils/clientIp.js.
export const UNRESOLVED_IP_MAX_MULTIPLIER = 10;
function warnUnresolvedIp(req) {
  const now = Date.now();
  if (now - lastUnresolvedIpWarnAt < UNRESOLVED_IP_WARN_INTERVAL_MS) return;
  lastUnresolvedIpWarnAt = now;
  const message =
    "rate-limit: client IP could not be resolved; using the shared fallback bucket. Set TRUST_PROXY_IP_HEADERS=true behind a reverse proxy.";
  logger.warn({ method: req.method }, message);
  if (process.env.NODE_ENV === "production") {
    void notifyAlert({
      level: "warning",
      title: "Rate limit: istemci IP çözülemiyor",
      details: message,
      dedupeKey: "rate-limit:unresolved-ip",
    });
  }
}

export function resetUnresolvedIpWarning() {
  lastUnresolvedIpWarnAt = 0;
}

function resolveKey(req) {
  // IPv6 clients are keyed by /64 so rotating addresses in one prefix does
  // not give a fresh budget per address.
  const ip = ipBucket(req.ip) || "unresolved";
  const method = String(req.method || "GET").toUpperCase();
  let path = "";
  try {
    path = new URL(req.url || "/", "http://localhost").pathname;
  } catch {
    path = req.url || "";
  }
  return `${method}:${ip}:${path}`;
}

function buildBucketKey(baseKey, windowMs, now = Date.now()) {
  return `${baseKey}:${Math.floor(now / windowMs)}`;
}

function incrementMemoryBucket(baseKey, windowMs, now = Date.now()) {
  const key = buildBucketKey(baseKey, windowMs, now);
  const expiresAt = (Math.floor(now / windowMs) + 1) * windowMs;
  const entry = memoryBuckets.get(key);

  if (!entry || entry.expiresAt <= now) {
    memoryBuckets.set(key, { count: 1, expiresAt });
    return 1;
  }

  entry.count += 1;
  return entry.count;
}

async function incrementPersistentBucket(baseKey, windowMs, now = Date.now()) {
  const windowIndex = Math.floor(now / windowMs);
  const key = `${baseKey}:${windowIndex}`;
  const expiresAt = new Date((windowIndex + 1) * windowMs);

  const bucket = await RateLimitBucket.findOneAndUpdate(
    { key },
    {
      $inc: { count: 1 },
      $setOnInsert: { expiresAt },
    },
    {
      new: true,
      upsert: true,
      setDefaultsOnInsert: true,
    }
  ).lean();

  return Number(bucket?.count || 0);
}

export function rateLimit({
  windowMs,
  max,
  message,
  persistent = false,
  persistentMethods = [],
  keyPrefix = "",
  // A fixed name used in place of the request path, so a route with an id in
  // its path (e.g. /orders/track/:number) shares one bucket per client
  // instead of giving every guessed id a fresh budget.
  routeKey = "",
}) {
  return async (req, res, next) => {
    const ipResolved = Boolean(req.ip);
    if (!ipResolved) warnUnresolvedIp(req);
    const effectiveMax = ipResolved ? max : max * UNRESOLVED_IP_MAX_MULTIPLIER;
    const now = Date.now();
    const method = String(req.method || "GET").toUpperCase();
    const baseKey = routeKey
      ? `${keyPrefix || "route"}:${method}:${ipBucket(req.ip) || "unresolved"}:${routeKey}`
      : keyPrefix
        ? `${keyPrefix}:${resolveKey(req)}`
        : resolveKey(req);
    const usePersistent =
      persistent === true ||
      (Array.isArray(persistentMethods) && persistentMethods.includes(method));
    let count = 0;

    try {
      count = usePersistent
        ? await incrementPersistentBucket(baseKey, windowMs, now)
        : incrementMemoryBucket(baseKey, windowMs, now);
    } catch {
      count = incrementMemoryBucket(baseKey, windowMs, now);
    }

    if (count > effectiveMax) {
      res.status(429).json(message || { message: "Çok fazla istek" });
      return;
    }

    return next();
  };
}

const defaultWindow = Number(process.env.RATE_LIMIT_WINDOW_MS || 15 * 60 * 1000);
const defaultMax = Number(process.env.RATE_LIMIT_MAX || 600);
const strictWindow = Number(process.env.RATE_LIMIT_STRICT_WINDOW_MS || 60 * 1000);
const strictMax = Number(process.env.RATE_LIMIT_STRICT_MAX || 20);
const refreshWindow = Number(process.env.RATE_LIMIT_REFRESH_WINDOW_MS || 60 * 1000);
const refreshMax = Number(process.env.RATE_LIMIT_REFRESH_MAX || 200);
const mediaWindow = Number(process.env.RATE_LIMIT_MEDIA_WINDOW_MS || 15 * 60 * 1000);
const mediaMax = Number(process.env.RATE_LIMIT_MEDIA_MAX || 50);
const mediaSignatureWindow = Number(
  process.env.RATE_LIMIT_MEDIA_SIGNATURE_WINDOW_MS || 15 * 60 * 1000
);
const mediaSignatureMax = Number(process.env.RATE_LIMIT_MEDIA_SIGNATURE_MAX || 30);

export const generalLimiter = rateLimit({
  windowMs: defaultWindow,
  max: defaultMax,
  persistentMethods: ["POST", "PUT", "PATCH", "DELETE"],
});

// Same budget as generalLimiter but in memory only: used for the public
// pageview beacon so a visit costs one DB write (the visit itself), not two.
export const visitTrackingLimiter = rateLimit({
  windowMs: defaultWindow,
  max: defaultMax,
  keyPrefix: "visit",
});

export const strictLimiter = rateLimit({
  windowMs: strictWindow,
  max: strictMax,
  message: { message: "Çok fazla istek. Lütfen daha sonra tekrar deneyin." },
  persistent: true,
});

// Public order tracking: one budget per client across all order numbers, so
// order numbers cannot be guessed for a known e-mail.
export const orderTrackLimiter = rateLimit({
  windowMs: strictWindow,
  max: strictMax,
  message: { message: "Çok fazla istek. Lütfen daha sonra tekrar deneyin." },
  persistent: true,
  routeKey: "orders/track",
});

export const refreshLimiter = rateLimit({
  windowMs: refreshWindow,
  max: refreshMax,
  persistent: true,
});

export const mediaUploadLimiter = rateLimit({
  windowMs: mediaWindow,
  max: mediaMax,
  message: { message: "Yükleme limiti aşıldı. Lütfen daha sonra tekrar deneyin." },
  persistent: true,
});

export const mediaSignatureLimiter = rateLimit({
  windowMs: mediaSignatureWindow,
  max: mediaSignatureMax,
  message: { message: "Yükleme limiti aşıldı. Lütfen daha sonra tekrar deneyin." },
  persistent: true,
});

const contactWindow = Number(
  process.env.RATE_LIMIT_CONTACT_WINDOW_MS || 10 * 60 * 1000
);
const contactMax = Number(process.env.RATE_LIMIT_CONTACT_MAX || 5);

export const contactMessageLimiter = rateLimit({
  windowMs: contactWindow,
  max: contactMax,
  message: {
    message:
      "Kısa sürede çok fazla mesaj gönderildi. Lütfen biraz sonra tekrar deneyin.",
  },
  persistent: true,
});

// Callback: kullanıcı ödeme sonrası geri döndüğünde IP başına 30 req/dk izin ver.
// Normal akışta bir kullanıcı 1-2 kez callback'e düşer; bu limit bot spamini keser.
const callbackWindow = Number(
  process.env.RATE_LIMIT_CALLBACK_WINDOW_MS || 60 * 1000
);
const callbackMax = Number(process.env.RATE_LIMIT_CALLBACK_MAX || 30);

export const callbackLimiter = rateLimit({
  windowMs: callbackWindow,
  max: callbackMax,
  message: { message: "İstek limiti aşıldı" },
});

// Public payment status polling from the result page (one request every few
// seconds per tab). Its own bucket so polling never uses up the callback
// limit and customers behind a shared mobile IP are not cut off.
export const paymentStatusLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: Number(process.env.RATE_LIMIT_PAYMENT_STATUS_MAX || 60),
  message: { message: "İstek limiti aşıldı" },
});

// ─── Keyed attempt limiters ──────────────────────────────────────────────────
// Counters keyed by something other than the client IP (an e-mail address, an
// account). Keys are hashed before storage so no address lands in the buckets
// collection. Buckets are persistent with an in-memory fallback, like rateLimit.

function hashAttemptKey(value) {
  return crypto
    .createHash("sha256")
    .update(String(value || "").trim().toLowerCase())
    .digest("hex");
}

async function readPersistentBucket(key) {
  const bucket = await RateLimitBucket.findOne({ key }).lean();
  if (!bucket) return 0;
  const expiresAt = bucket.expiresAt ? new Date(bucket.expiresAt).getTime() : 0;
  if (expiresAt && expiresAt <= Date.now()) return 0;
  return Number(bucket.count || 0);
}

function readMemoryBucket(key, now = Date.now()) {
  const entry = memoryBuckets.get(key);
  if (!entry || entry.expiresAt <= now) return 0;
  return entry.count;
}

export function createAttemptLimiter({ name, windowMs, max }) {
  const baseKeyFor = (value) => `attempt:${name}:${hashAttemptKey(value)}`;
  const isEmpty = (value) => !String(value || "").trim();

  async function count(value, now = Date.now()) {
    if (isEmpty(value)) return 0;
    const key = buildBucketKey(baseKeyFor(value), windowMs, now);
    try {
      return Math.max(await readPersistentBucket(key), readMemoryBucket(key, now));
    } catch {
      return readMemoryBucket(key, now);
    }
  }

  return {
    max,
    windowMs,
    /** Attempts recorded for the key in the current window. */
    count,
    /** True when the key already used up its attempts in the current window. */
    async isBlocked(value) {
      return (await count(value)) >= max;
    },
    /** Records one attempt; `blocked` is true once the limit is exceeded. */
    async hit(value) {
      if (isEmpty(value)) return { count: 0, blocked: false };
      const now = Date.now();
      let attempts = 0;
      try {
        attempts = await incrementPersistentBucket(baseKeyFor(value), windowMs, now);
      } catch {
        attempts = incrementMemoryBucket(baseKeyFor(value), windowMs, now);
      }
      return { count: attempts, blocked: attempts > max };
    },
    /** Clears the current window (e.g. after a successful login). */
    async reset(value) {
      if (isEmpty(value)) return;
      const key = buildBucketKey(baseKeyFor(value), windowMs);
      memoryBuckets.delete(key);
      try {
        await RateLimitBucket.deleteOne({ key });
      } catch {
        // the bucket expires on its own
      }
    },
  };
}

// Failed password checks per account (login, password change, e-mail change).
// Counted for unknown addresses too, so the block never reveals whether an
// account exists.
const accountPasswordWindow = Number(
  process.env.RATE_LIMIT_ACCOUNT_PASSWORD_WINDOW_MS || 15 * 60 * 1000
);
const accountPasswordMax = Number(process.env.RATE_LIMIT_ACCOUNT_PASSWORD_MAX || 10);

export function buildAccountPasswordBlockMessage(windowMs) {
  const ms = Number(windowMs);
  const minutes = Number.isFinite(ms) && ms > 0 ? Math.max(1, Math.round(ms / 60000)) : 15;
  return `Bu hesap için çok fazla hatalı şifre denemesi yapıldı. Güvenliğiniz için lütfen ${minutes} dakika sonra tekrar deneyin veya şifrenizi sıfırlayın.`;
}

export const ACCOUNT_PASSWORD_BLOCK_MESSAGE =
  buildAccountPasswordBlockMessage(accountPasswordWindow);

export const accountPasswordFailureLimiter = createAttemptLimiter({
  name: "account-password",
  windowMs: accountPasswordWindow,
  max: accountPasswordMax,
});

// The tight limit above is keyed on (account, client IP), so a stranger who
// knows an address cannot lock its owner out. This account-wide limit is much
// higher and still stops guessing spread over many IPs.
const accountPasswordGlobalMax = Number(
  process.env.RATE_LIMIT_ACCOUNT_PASSWORD_GLOBAL_MAX || 100
);

export const accountPasswordGlobalLimiter = createAttemptLimiter({
  name: "account-password-global",
  windowMs: accountPasswordWindow,
  max: accountPasswordGlobalMax,
});

// Above the soft cap a clean client still gets one try, so the total is
// bounded by this hard ceiling: past it every client is blocked for the rest
// of the window (the owner can still use password reset).
const accountPasswordHardMax = Math.max(
  accountPasswordGlobalMax,
  Number(process.env.RATE_LIMIT_ACCOUNT_PASSWORD_HARD_MAX || accountPasswordGlobalMax * 3)
);

function accountIpKey(account, ip) {
  const value = String(account || "").trim();
  if (!value) return "";
  // One IPv6 host can use its whole /64; count it as one client.
  return `${value}|${ipBucket(ip) || "unresolved"}`;
}

/**
 * Failed password checks for an account, counted per (account, IP) and per account.
 * Once the account-wide cap is reached only clients that already failed in
 * this window are blocked: a clean IP (the real owner) can still sign in, and
 * spread-out guessing gets at most one try per new IP, up to a hard
 * account-wide ceiling after which every client is blocked.
 */
export const accountPasswordGuard = {
  async isBlocked(account, ip) {
    const key = accountIpKey(account, ip);
    if (await accountPasswordFailureLimiter.isBlocked(key)) return true;
    const globalCount = await accountPasswordGlobalLimiter.count(account);
    if (globalCount < accountPasswordGlobalLimiter.max) return false;
    if (globalCount >= accountPasswordHardMax) return true;
    return (await accountPasswordFailureLimiter.count(key)) > 0;
  },
  /**
   * Call before checking a password. Above the account-wide soft cap the one
   * try a clean client gets is reserved here, atomically, so parallel
   * requests from one client cannot all pass the check. Pass the result to
   * hit() on a failed password so a reserved try is not counted twice.
   * @returns {Promise<{ blocked: boolean, reserved: boolean }>}
   */
  async begin(account, ip) {
    const key = accountIpKey(account, ip);
    if (await accountPasswordFailureLimiter.isBlocked(key)) return { blocked: true, reserved: false };
    const globalCount = await accountPasswordGlobalLimiter.count(account);
    if (globalCount < accountPasswordGlobalLimiter.max) return { blocked: false, reserved: false };
    if (globalCount >= accountPasswordHardMax) return { blocked: true, reserved: false };
    if ((await accountPasswordFailureLimiter.count(key)) > 0) return { blocked: true, reserved: false };
    // Counted up front: a parallel request from the same client sees 2 here.
    const perIp = await accountPasswordFailureLimiter.hit(key);
    if (perIp.count > 1) return { blocked: true, reserved: true };
    const global = await accountPasswordGlobalLimiter.hit(account);
    return { blocked: global.count > accountPasswordHardMax, reserved: true };
  },
  async hit(account, ip, attempt = null) {
    if (attempt?.reserved) return;
    await accountPasswordFailureLimiter.hit(accountIpKey(account, ip));
    const global = await accountPasswordGlobalLimiter.hit(account);
    if (global.count === accountPasswordGlobalLimiter.max + 1) {
      void notifyAlert({
        level: "warning",
        title: "Bir hesaba çok sayıda IP'den hatalı şifre denemesi",
        details: {
          account: String(account || "").trim().toLowerCase(),
          failures: global.count,
          windowMinutes: Math.round(accountPasswordWindow / 60000),
        },
        dedupeKey: `account-password-global:${hashAttemptKey(account)}`,
      });
    }
  },
  async reset(account, ip) {
    await accountPasswordFailureLimiter.reset(accountIpKey(account, ip));
    await accountPasswordGlobalLimiter.reset(account);
  },
};

// Password reset: requests per e-mail address (the IP limit is the middleware
// below). Over the limit the endpoint still answers with the neutral message.
const passwordResetEmailWindow = Number(
  process.env.RATE_LIMIT_PASSWORD_RESET_EMAIL_WINDOW_MS || 60 * 60 * 1000
);
const passwordResetEmailMax = Number(process.env.RATE_LIMIT_PASSWORD_RESET_EMAIL_MAX || 3);

export const passwordResetEmailLimiter = createAttemptLimiter({
  name: "password-reset-email",
  windowMs: passwordResetEmailWindow,
  max: passwordResetEmailMax,
});

const passwordResetIpWindow = Number(
  process.env.RATE_LIMIT_PASSWORD_RESET_IP_WINDOW_MS || 15 * 60 * 1000
);
const passwordResetIpMax = Number(process.env.RATE_LIMIT_PASSWORD_RESET_IP_MAX || 10);
const PASSWORD_RESET_LIMIT_MESSAGE = {
  message:
    "Kısa sürede çok fazla şifre sıfırlama isteği yapıldı. Lütfen biraz sonra tekrar deneyin.",
};

export const forgotPasswordLimiter = rateLimit({
  windowMs: passwordResetIpWindow,
  max: passwordResetIpMax,
  message: PASSWORD_RESET_LIMIT_MESSAGE,
  persistent: true,
  keyPrefix: "password-reset",
});

export const resetPasswordLimiter = rateLimit({
  windowMs: passwordResetIpWindow,
  max: passwordResetIpMax,
  message: PASSWORD_RESET_LIMIT_MESSAGE,
  persistent: true,
  keyPrefix: "password-reset",
});
