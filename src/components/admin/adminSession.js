import {
  REFRESH_OK,
  REFRESH_UNAUTHORIZED,
  getAccessToken,
  getUser,
  refreshSession,
} from "../../api/client.js";
import { authApi } from "../../api/auth.js";

// Restores the admin session without logging the admin out on a hiccup:
// network errors and 5xx answers are retried with backoff, and only a real
// 401/403 from the server ends the session.

export const SESSION_RETRY_DELAYS_MS = [500, 1500, 4000];

export const SESSION_AUTHENTICATED = "authenticated";
export const SESSION_ANONYMOUS = "anonymous";
export const SESSION_UNAVAILABLE = "unavailable";

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function isTransientAuthError(error) {
  const status = Number(error?.status);
  if (!Number.isFinite(status)) return true;
  return status === 0 || status === 408 || status === 429 || status >= 500;
}

async function retryTransient(task, { delays, sleep, isTransient }) {
  for (let attempt = 0; ; attempt += 1) {
    const result = await task();
    if (!isTransient(result) || attempt >= delays.length) return result;
    await sleep(delays[attempt]);
  }
}

/**
 * Resolves the current session to one of:
 *  - { status: "authenticated", user }
 *  - { status: "anonymous" }            (no session, or the server rejected it)
 *  - { status: "unavailable", user? }   (server unreachable; the cached user is
 *                                        returned when there is one)
 */
export async function restoreSession({
  delays = SESSION_RETRY_DELAYS_MS,
  sleep = defaultSleep,
  refresh = refreshSession,
  fetchMe = () => authApi.me(),
} = {}) {
  if (!getAccessToken()) {
    const outcome = await retryTransient(refresh, {
      delays,
      sleep,
      isTransient: (value) => value !== REFRESH_OK && value !== REFRESH_UNAUTHORIZED,
    });
    if (outcome === REFRESH_UNAUTHORIZED) return { status: SESSION_ANONYMOUS };
    if (outcome !== REFRESH_OK) {
      const cached = getUser();
      return { status: SESSION_UNAVAILABLE, user: cached || null };
    }
  }

  const result = await retryTransient(
    async () => {
      try {
        return { user: await fetchMe() };
      } catch (error) {
        return { error };
      }
    },
    {
      delays,
      sleep,
      isTransient: (value) => Boolean(value.error) && isTransientAuthError(value.error),
    }
  );

  if (result.user) return { status: SESSION_AUTHENTICATED, user: result.user };
  if (result.error && isTransientAuthError(result.error)) {
    return { status: SESSION_UNAVAILABLE, user: getUser() || null };
  }
  return { status: SESSION_ANONYMOUS };
}
