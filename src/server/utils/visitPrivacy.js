import crypto from "crypto";
import net from "net";

/**
 * Data minimisation for visit tracking. Visit records keep only what the
 * admin analytics need: a truncated IP (network, not host), the device class
 * and the browser family. The raw user agent is never stored.
 */

/** Longest range the admin visit analytics offer (days). */
export const VISIT_ANALYTICS_MAX_DAYS = 180;
/**
 * Visits are kept long enough for the longest analytics range to be compared
 * with the period before it (2 x 180 days plus a margin).
 */
export const VISIT_RETENTION_DAYS = 400;
export const VISIT_DEDUPE_WINDOW_MS = 4000;
const NAV_ID_PATTERN = /^[A-Za-z0-9-]{8,64}$/;

// Pages whose URL carries a secret (the e-mailed password reset link).
const PRIVATE_VISIT_PATHS = ["/reset-password"];
const SECRET_QUERY_PARAMS = ["token"];

/** True for pages that must never be stored as a visit. */
export function isPrivateVisitPath(path) {
  const value = String(path || "");
  return PRIVATE_VISIT_PATHS.some((prefix) => value === prefix || value.startsWith(`${prefix}/`) || value.startsWith(`${prefix}?`));
}

/** Removes secret parameters (e.g. a reset token) from a query string. */
export function stripSecretQueryParams(query) {
  const raw = String(query || "").replace(/^\?/, "");
  if (!raw) return "";
  const params = new URLSearchParams(raw);
  let changed = false;
  SECRET_QUERY_PARAMS.forEach((name) => {
    if (params.has(name)) {
      params.delete(name);
      changed = true;
    }
  });
  return changed ? params.toString() : raw;
}

/** Same as stripSecretQueryParams for a full URL (the referrer). */
export function stripSecretUrlParams(url) {
  const value = String(url || "");
  const index = value.indexOf("?");
  if (index < 0) return value;
  const hashIndex = value.indexOf("#", index);
  const query = value.slice(index + 1, hashIndex < 0 ? undefined : hashIndex);
  const stripped = stripSecretQueryParams(query);
  if (stripped === query) return value;
  const hash = hashIndex < 0 ? "" : value.slice(hashIndex);
  return `${value.slice(0, index)}${stripped ? `?${stripped}` : ""}${hash}`;
}

/** Per-navigation id sent by the client; anything else is ignored. */
export function normalizeNavId(value) {
  const text = String(value || "").trim();
  return NAV_ID_PATTERN.test(text) ? text : "";
}

function expandIpv6(address) {
  let value = String(address || "").toLowerCase();
  const zoneIndex = value.indexOf("%");
  if (zoneIndex >= 0) value = value.slice(0, zoneIndex);

  // IPv4-mapped tail (::ffff:1.2.3.4) -> two hextets.
  const lastColon = value.lastIndexOf(":");
  const tail = value.slice(lastColon + 1);
  if (tail.includes(".") && net.isIPv4(tail)) {
    const octets = tail.split(".").map(Number);
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    value = `${value.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const [head, rest] = value.split("::");
  const headParts = head ? head.split(":") : [];
  const restParts = rest !== undefined && rest !== "" ? rest.split(":") : [];
  const missing = value.includes("::") ? 8 - headParts.length - restParts.length : 0;
  const parts = [...headParts, ...Array(Math.max(0, missing)).fill("0"), ...restParts];
  if (parts.length !== 8) return null;
  return parts.map((part) => part.padStart(4, "0"));
}

/**
 * IPv4 -> /24 (last octet zeroed), IPv6 -> /48. IPv4-mapped IPv6 addresses
 * are treated as IPv4. Anything unparseable becomes "".
 */
export function anonymizeIp(raw) {
  const value = String(raw || "").trim();
  if (!value) return "";

  if (net.isIPv4(value)) {
    const octets = value.split(".");
    return `${octets[0]}.${octets[1]}.${octets[2]}.0`;
  }

  if (net.isIPv6(value)) {
    const mapped = value.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i);
    if (mapped && net.isIPv4(mapped[1])) return anonymizeIp(mapped[1]);
    const hextets = expandIpv6(value);
    if (!hextets) return "";
    const prefix = hextets.slice(0, 3).map((part) => part.replace(/^0+(?=.)/, ""));
    return `${prefix.join(":")}::`;
  }

  return "";
}

export function detectDevice(userAgentRaw) {
  const ua = String(userAgentRaw || "").toLowerCase();
  if (!ua) return "desktop";
  if (
    ua.includes("ipad") ||
    ua.includes("tablet") ||
    ua.includes("kindle") ||
    (ua.includes("android") && !ua.includes("mobile"))
  ) {
    return "tablet";
  }
  if (
    ua.includes("mobile") ||
    ua.includes("iphone") ||
    ua.includes("ipod") ||
    ua.includes("android")
  ) {
    return "mobile";
  }
  return "desktop";
}

export const BROWSER_FAMILIES = [
  "edge",
  "opera",
  "samsung",
  "yandex",
  "chrome",
  "firefox",
  "safari",
  "bot",
  "other",
];

/** Coarse browser family; order matters because most UAs mention several. */
export function detectBrowserFamily(userAgentRaw) {
  const ua = String(userAgentRaw || "").toLowerCase();
  if (!ua) return "other";
  if (/bot|crawler|spider|slurp|headless|lighthouse/.test(ua)) return "bot";
  if (ua.includes("edg/") || ua.includes("edge/") || ua.includes("edga/") || ua.includes("edgios/")) {
    return "edge";
  }
  if (ua.includes("opr/") || ua.includes("opera")) return "opera";
  if (ua.includes("samsungbrowser")) return "samsung";
  if (ua.includes("yabrowser")) return "yandex";
  if (ua.includes("firefox/") || ua.includes("fxios/")) return "firefox";
  if (ua.includes("chrome/") || ua.includes("crios/") || ua.includes("chromium/")) return "chrome";
  if (ua.includes("safari/")) return "safari";
  return "other";
}

/**
 * Key that makes repeated hits of the same pageview collide on a unique
 * index, so dedupe needs no read query.
 *
 * The client sends a random id per navigation (navId); retries and double
 * fires of the same navigation then share one key with no time-boundary
 * misses. Older clients without a navId fall back to a fixed 4 s bucket.
 */
export function buildVisitDedupeKey(sessionId, path, { navId = "", now = Date.now() } = {}) {
  const safeNavId = normalizeNavId(navId);
  const discriminator = safeNavId
    ? `nav:${safeNavId}`
    : `t:${Math.floor(Number(now) / VISIT_DEDUPE_WINDOW_MS)}`;
  return crypto
    .createHash("sha1")
    .update(`${sessionId}\n${path}\n${discriminator}`)
    .digest("base64url");
}
