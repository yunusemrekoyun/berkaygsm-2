/**
 * Returns `value` as a same-origin path (path + query + hash) or null.
 * Rejects absolute URLs and protocol-relative forms such as "//evil.example"
 * or "/\evil.example", which browsers treat as another host.
 */
export function toSameOriginPath(value, origin) {
  const raw = String(value || "").trim();
  if (!raw || !raw.startsWith("/")) return null;
  if (raw.startsWith("//") || raw.startsWith("/\\")) return null;
  // Control characters (tabs, newlines) are stripped by URL parsers.
  if (/[\u0000-\u001f\u007f]/.test(raw)) return null;
  try {
    const base = String(origin || "http://localhost");
    const url = new URL(raw, base);
    if (url.origin !== new URL(base).origin) return null;
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return null;
  }
}

/**
 * Login page URL that brings the user back to `returnTo` (a same-origin path)
 * after signing in. Falls back to the plain login page.
 */
export function loginUrlFor(returnTo) {
  const path = toSameOriginPath(returnTo);
  if (!path || path.startsWith("/account")) return "/account?view=login";
  return `/account?view=login&redirect=${encodeURIComponent(path)}`;
}
