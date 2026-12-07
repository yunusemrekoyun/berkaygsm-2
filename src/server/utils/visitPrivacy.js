import crypto from "crypto";
import net from "net";

/**
 * Data minimisation for visit tracking. Visit records keep only what the
 * admin analytics need: a truncated IP (network, not host), the device class
 * and the browser family. The raw user agent is never stored.
 */

export const VISIT_RETENTION_DAYS = 180;
export const VISIT_DEDUPE_WINDOW_MS = 4000;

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
 * Key that makes repeated hits of the same page in the same session within a
 * short window collide on a unique index, so dedupe needs no read query.
 */
export function buildVisitDedupeKey(sessionId, path, now = Date.now()) {
  const bucket = Math.floor(Number(now) / VISIT_DEDUPE_WINDOW_MS);
  return crypto
    .createHash("sha1")
    .update(`${sessionId}\n${path}\n${bucket}`)
    .digest("base64url");
}
