import net from "net";

// Single source of truth for "who is the client" (rate limiting, Turnstile,
// analytics). Production runs Next.js bound to 127.0.0.1 behind nginx, which
// sets X-Real-IP to $remote_addr and appends $remote_addr to X-Forwarded-For.
// The left-most X-Forwarded-For entries are client-controlled and spoofable,
// so only X-Real-IP or the right-most X-Forwarded-For entry are trusted.

const TRUE_VALUES = ["1", "true", "yes", "on"];
const FALSE_VALUES = ["0", "false", "no", "off"];

function readFlag(value) {
  const normalized = String(value || "").trim().toLowerCase();
  if (TRUE_VALUES.includes(normalized)) return true;
  if (FALSE_VALUES.includes(normalized)) return false;
  return null;
}

function stripIp(value = "") {
  let candidate = String(value || "").trim();
  if (!candidate) return "";

  const bracketMatch = candidate.match(/^\[([^\]]+)\](?::\d+)?$/);
  if (bracketMatch) {
    candidate = bracketMatch[1];
  }

  const ipv4PortMatch = candidate.match(/^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/);
  if (ipv4PortMatch) {
    candidate = ipv4PortMatch[1];
  }

  if (candidate.toLowerCase().startsWith("::ffff:")) {
    const mapped = candidate.slice(7);
    if (net.isIP(mapped)) return mapped;
  }

  return net.isIP(candidate) ? candidate : "";
}

function splitList(value) {
  return String(value || "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
}

/** Single-value header (X-Real-IP style); for lists the first entry is used. */
function normalizeIpCandidate(value = "") {
  const [first = ""] = splitList(value);
  return stripIp(first);
}

/** Right-most valid entry of a forwarded-for list (added by the nearest proxy). */
function lastForwardedIp(value = "") {
  const parts = splitList(value);
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    const ip = stripIp(parts[i]);
    if (ip) return ip;
  }
  return "";
}

export function isLoopbackIp(value = "") {
  const ip = stripIp(value);
  if (!ip) {
    return String(value || "").trim().toLowerCase() === "localhost";
  }
  if (net.isIPv4(ip)) return ip.startsWith("127.");
  return ip === "::1";
}

export function shouldTrustProxyIpHeaders(env = process.env, { directIp = "" } = {}) {
  const explicit = readFlag(env.TRUST_PROXY_IP_HEADERS);
  if (explicit !== null) return explicit;

  if (env.VERCEL || env.VERCEL_ENV || env.CF_PAGES || env.NETLIFY) return true;

  // Direct peer is loopback: only the local reverse proxy can reach us.
  if (directIp && isLoopbackIp(directIp)) return true;

  // The Node server is bound to a loopback interface (HOSTNAME=127.0.0.1),
  // so every request was relayed by the local reverse proxy.
  const bindHost = String(env.HOSTNAME || "").trim();
  if (bindHost && isLoopbackIp(bindHost)) return true;

  return false;
}

export function getClientIp(headers = {}, options = {}) {
  const env = options.env || process.env;
  const trustProxyHeaders =
    options.trustProxyHeaders ??
    shouldTrustProxyIpHeaders(env, { directIp: options.directIp });

  if (!trustProxyHeaders) {
    return normalizeIpCandidate(options.directIp || "");
  }

  const candidates = [];
  if (readFlag(env.TRUST_CF_CONNECTING_IP) === true) {
    candidates.push(normalizeIpCandidate(headers["cf-connecting-ip"]));
  }
  if (env.VERCEL || env.VERCEL_ENV) {
    candidates.push(normalizeIpCandidate(headers["x-vercel-forwarded-for"]));
  }
  candidates.push(
    normalizeIpCandidate(headers["x-real-ip"]),
    lastForwardedIp(headers["x-forwarded-for"]),
    normalizeIpCandidate(options.directIp)
  );

  return candidates.find(Boolean) || "";
}

/** Expands an IPv6 address to 8 groups of 4 hex digits ("" if invalid). */
export function expandIPv6(value = "") {
  let ip = String(value || "").trim().toLowerCase();
  if (!net.isIPv6(ip)) return "";
  const zoneIndex = ip.indexOf("%");
  if (zoneIndex >= 0) ip = ip.slice(0, zoneIndex);

  // Trailing dotted IPv4 (e.g. ::ffff:1.2.3.4) becomes two hex groups.
  const v4Match = ip.match(/(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (v4Match) {
    const octets = v4Match[1].split(".").map(Number);
    const tail = [
      ((octets[0] << 8) | octets[1]).toString(16),
      ((octets[2] << 8) | octets[3]).toString(16),
    ].join(":");
    ip = ip.slice(0, -v4Match[1].length) + tail;
  }

  const [head, tail = null] = ip.split("::");
  const headGroups = head ? head.split(":") : [];
  const tailGroups = tail === null ? [] : tail ? tail.split(":") : [];
  const missing = 8 - headGroups.length - tailGroups.length;
  const groups =
    tail === null
      ? headGroups
      : [...headGroups, ...Array(Math.max(missing, 0)).fill("0"), ...tailGroups];
  if (groups.length !== 8) return "";
  return groups.map((group) => group.padStart(4, "0")).join(":");
}

/**
 * Key for per-client limits. One IPv6 subscriber usually owns a whole /64 and
 * can rotate addresses inside it, so IPv6 is bucketed by /64; IPv4 stays as is.
 */
export function ipBucket(value = "") {
  const ip = String(value || "").trim();
  if (!ip) return "";
  if (net.isIPv6(ip)) {
    const full = expandIPv6(ip);
    if (!full) return ip;
    return `${full.split(":").slice(0, 4).join(":")}::/64`;
  }
  return ip;
}
