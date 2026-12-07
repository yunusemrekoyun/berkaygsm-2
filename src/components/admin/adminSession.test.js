import { afterEach, describe, expect, it, vi } from "vitest";
import {
  REFRESH_OK,
  REFRESH_UNAUTHORIZED,
  REFRESH_UNAVAILABLE,
  setAccessToken,
  setUser,
} from "../../api/client.js";
import {
  SESSION_ANONYMOUS,
  SESSION_AUTHENTICATED,
  SESSION_UNAVAILABLE,
  isTransientAuthError,
  restoreSession,
} from "./adminSession.js";

const sleep = vi.fn(async () => {});
const delays = [1, 2, 3];
const admin = { id: "a1", role: "admin" };
const apiError = (status) => Object.assign(new Error("x"), { status });

afterEach(() => {
  setAccessToken(null);
  setUser(null);
  vi.clearAllMocks();
});

describe("isTransientAuthError", () => {
  it("treats network errors and 5xx as transient, 401/403 as final", () => {
    expect(isTransientAuthError(apiError(0))).toBe(true);
    expect(isTransientAuthError(apiError(503))).toBe(true);
    expect(isTransientAuthError(apiError(401))).toBe(false);
    expect(isTransientAuthError(apiError(403))).toBe(false);
  });
});

describe("restoreSession", () => {
  it("retries /auth/me with backoff on transient failures", async () => {
    setAccessToken("t");
    const fetchMe = vi
      .fn()
      .mockRejectedValueOnce(apiError(0))
      .mockRejectedValueOnce(apiError(502))
      .mockResolvedValueOnce(admin);
    const result = await restoreSession({ delays, sleep, fetchMe });
    expect(result).toEqual({ status: SESSION_AUTHENTICATED, user: admin });
    expect(fetchMe).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenNthCalledWith(1, 1);
    expect(sleep).toHaveBeenNthCalledWith(2, 2);
  });

  it("keeps the cached admin when the server stays unreachable", async () => {
    setAccessToken("t");
    setUser(admin);
    const fetchMe = vi.fn().mockRejectedValue(apiError(0));
    const result = await restoreSession({ delays, sleep, fetchMe });
    expect(result).toEqual({ status: SESSION_UNAVAILABLE, user: admin });
    expect(fetchMe).toHaveBeenCalledTimes(4);
  });

  it("ends the session on a real 401 without retrying", async () => {
    setAccessToken("t");
    const fetchMe = vi.fn().mockRejectedValue(apiError(401));
    const result = await restoreSession({ delays, sleep, fetchMe });
    expect(result.status).toBe(SESSION_ANONYMOUS);
    expect(fetchMe).toHaveBeenCalledTimes(1);
  });

  it("retries the refresh only while the server is unreachable", async () => {
    const refresh = vi
      .fn()
      .mockResolvedValueOnce(REFRESH_UNAVAILABLE)
      .mockResolvedValueOnce(REFRESH_OK);
    const fetchMe = vi.fn().mockResolvedValue(admin);
    expect((await restoreSession({ delays, sleep, refresh, fetchMe })).status).toBe(
      SESSION_AUTHENTICATED
    );
    expect(refresh).toHaveBeenCalledTimes(2);

    const deadRefresh = vi.fn().mockResolvedValue(REFRESH_UNAUTHORIZED);
    expect((await restoreSession({ delays, sleep, refresh: deadRefresh, fetchMe })).status).toBe(
      SESSION_ANONYMOUS
    );
    expect(deadRefresh).toHaveBeenCalledTimes(1);
  });
});
