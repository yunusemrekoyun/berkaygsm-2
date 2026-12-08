import { useSyncExternalStore } from "react";
import { AUTH_LOST_EVENT, hasAuthSession } from "../api/client";

const subscribe = (onChange) => {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(AUTH_LOST_EVENT, onChange);
  return () => window.removeEventListener(AUTH_LOST_EVENT, onChange);
};

const getServerSnapshot = () => false;

/**
 * Whether this browser holds a (cached) login. The server cannot see browser
 * storage, so the hydration render always reports false and React re-renders
 * with the stored value right after; client-side navigations read it at once.
 * Use this instead of calling hasAuthSession() during render.
 */
export default function useHasAuthSession() {
  return useSyncExternalStore(subscribe, hasAuthSession, getServerSnapshot);
}
