import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AUTH_LOST_EVENT,
  REFRESH_OK,
  REFRESH_UNAUTHORIZED,
  REFRESH_UNAVAILABLE,
  getAccessToken,
  http,
  refreshSession,
  setAccessToken,
} from "./client.js";

const json = (status, body) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

function routeFetch(routes) {
  return vi.fn(async (url) => {
    const path = String(url).replace(/^\/api/, "");
    const handler = routes[path];
    if (!handler) throw new Error(`unexpected ${path}`);
    return handler();
  });
}

let target;
beforeEach(() => {
  target = new EventTarget();
  vi.stubGlobal("window", target);
  setAccessToken("old-token");
});
afterEach(() => {
  vi.unstubAllGlobals();
  setAccessToken(null);
});

describe("refreshSession", () => {
  it("tells a dead session from an unreachable server", async () => {
    vi.stubGlobal("fetch", routeFetch({ "/auth/refresh": () => json(401, {}) }));
    expect(await refreshSession()).toBe(REFRESH_UNAUTHORIZED);

    vi.stubGlobal("fetch", routeFetch({ "/auth/refresh": () => json(503, {}) }));
    expect(await refreshSession()).toBe(REFRESH_UNAVAILABLE);

    vi.stubGlobal("fetch", routeFetch({ "/auth/refresh": () => json(429, {}) }));
    expect(await refreshSession()).toBe(REFRESH_UNAVAILABLE);

    vi.stubGlobal("fetch", routeFetch({ "/auth/refresh": () => json(408, {}) }));
    expect(await refreshSession()).toBe(REFRESH_UNAVAILABLE);

    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    expect(await refreshSession()).toBe(REFRESH_UNAVAILABLE);

    vi.stubGlobal("fetch", routeFetch({ "/auth/refresh": () => json(200, { accessToken: "new" }) }));
    expect(await refreshSession()).toBe(REFRESH_OK);
    expect(getAccessToken()).toBe("new");
  });
});

describe("http auth handling", () => {
  it("keeps the session when the refresh endpoint is unreachable", async () => {
    const lost = vi.fn();
    target.addEventListener(AUTH_LOST_EVENT, lost);
    vi.stubGlobal(
      "fetch",
      routeFetch({
        "/auth/me": () => json(401, {}),
        "/auth/refresh": () => json(502, {}),
      })
    );

    const error = await http("/auth/me", { auth: true }).catch((e) => e);
    expect(error.status).toBe(0);
    expect(getAccessToken()).toBe("old-token");
    expect(lost).not.toHaveBeenCalled();
  });

  it("keeps the session when the refresh endpoint is rate limited", async () => {
    const lost = vi.fn();
    target.addEventListener(AUTH_LOST_EVENT, lost);
    vi.stubGlobal(
      "fetch",
      routeFetch({
        "/admin-notifications": () => json(401, {}),
        "/auth/refresh": () => json(429, {}),
      })
    );

    const error = await http("/admin-notifications", { auth: true }).catch((e) => e);
    expect(error.status).toBe(0);
    expect(getAccessToken()).toBe("old-token");
    expect(lost).not.toHaveBeenCalled();
  });

  it("clears auth and announces the loss when the session is really gone", async () => {
    const lost = vi.fn();
    target.addEventListener(AUTH_LOST_EVENT, lost);
    vi.stubGlobal(
      "fetch",
      routeFetch({
        "/admin-notifications": () => json(401, {}),
        "/auth/refresh": () => json(401, {}),
      })
    );

    const error = await http("/admin-notifications", { auth: true }).catch((e) => e);
    expect(error.status).toBe(401);
    expect(getAccessToken()).toBeNull();
    expect(lost).toHaveBeenCalledTimes(1);
  });

  it("retries the request after a successful refresh", async () => {
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      routeFetch({
        "/admin-notifications": () => (calls++ === 0 ? json(401, {}) : json(200, { items: [] })),
        "/auth/refresh": () => json(200, { accessToken: "fresh" }),
      })
    );
    expect(await http("/admin-notifications", { auth: true })).toEqual({ items: [] });
    expect(getAccessToken()).toBe("fresh");
  });
});
