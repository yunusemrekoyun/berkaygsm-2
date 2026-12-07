"use client";

import { useEffect, useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import AdminLayout from "../layout/AdminLayout.jsx";
import LoginForm from "../auth/LoginForm.jsx";
import { authApi } from "../../api/auth.js";
import {
  AUTH_LOST_EVENT,
  getUser as getUserCache,
  setUser as setUserCache,
  getAccessToken,
  hasAttemptedSessionRestore,
  markSessionRestoreAttempted,
  clearAuthState,
} from "../../api/client.js";
import {
  SESSION_AUTHENTICATED,
  SESSION_UNAVAILABLE,
  restoreSession,
} from "./adminSession.js";

function parseErr(error) {
  try {
    const msg = JSON.parse(error?.message || "")?.message;
    if (msg) return msg;
  } catch {
    // ignore
  }
  return error?.message?.replace(/^Error:\s?/, "") || "Bir hata oluştu";
}

function resolveFallbackPath() {
  if (typeof window === "undefined") return "/";
  try {
    const stored = window.sessionStorage.getItem("lastPublicPath");
    if (stored && stored.startsWith("/") && !stored.startsWith("/admin")) {
      return stored;
    }
  } catch {
    // ignore
  }
  return "/";
}

function AdminLoginScreen({ onLogin }) {
  const [error, setError] = useState("");

  return (
    <section className="min-h-screen bg-[linear-gradient(180deg,#eef7ff_0%,#ffffff_100%)] px-4 py-12 sm:px-6">
      <div className="mx-auto flex min-h-[calc(100vh-96px)] max-w-md items-center">
        <div className="w-full rounded-3xl border border-sky-200 bg-white p-6 shadow-[0_24px_60px_rgba(12,74,110,0.12)]">
          <div className="inline-flex rounded-full border border-sky-200 bg-sky-50 px-3 py-1 text-xs font-semibold uppercase tracking-[0.18em] text-sky-800">
            CepLife Admin
          </div>
          <h1 className="mt-4 text-3xl font-semibold text-slate-900">
            Yönetici girişi
          </h1>

          {error ? (
            <div className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
              {error}
            </div>
          ) : null}

          <div className="mt-6">
            <LoginForm
              loadingText="Giriş yapılıyor..."
              showForgotPassword={false}
              onSubmit={async (values) => {
                setError("");
                try {
                  const loginResult = await authApi.login({
                    email: values.email,
                    password: values.pass,
                    turnstileToken: values.turnstileToken,
                  });
                  if (
                    (loginResult?.user?.role || "").toLowerCase() !== "admin"
                  ) {
                    await authApi.logout();
                    throw new Error("Bu alan sadece yöneticiler içindir");
                  }
                  await onLogin?.();
                } catch (err) {
                  setError(parseErr(err));
                }
              }}
            />
          </div>
        </div>
      </div>
    </section>
  );
}

export default function AdminGateClient({
  children,
  maintenanceModeEnabled = false,
}) {
  const router = useRouter();
  const pathname = usePathname() || "/admin";
  const searchParams = useSearchParams();
  const [initializing, setInitializing] = useState(true);
  const [user, setUser] = useState(() => getUserCache());
  const [connectionError, setConnectionError] = useState(false);
  const [retryCounter, setRetryCounter] = useState(0);
  const paramsKey = useMemo(
    () => (searchParams ? searchParams.toString() : ""),
    [searchParams],
  );
  const currentHref = useMemo(
    () => (paramsKey ? `${pathname}?${paramsKey}` : pathname),
    [paramsKey, pathname],
  );

  useEffect(() => {
    let mounted = true;

    const finish = (nextUser, { unavailable = false } = {}) => {
      if (!mounted) return;
      setUser(nextUser || null);
      setConnectionError(unavailable && !nextUser);
      setInitializing(false);
    };

    (async () => {
      if (!getAccessToken() && !getUserCache()) {
        // A manual retry after a connection error always tries again.
        if (hasAttemptedSessionRestore() && retryCounter === 0) {
          finish(null);
          return;
        }
        markSessionRestoreAttempted();
      }

      const session = await restoreSession();
      if (session.status === SESSION_AUTHENTICATED) {
        setUserCache(session.user);
        finish(session.user);
        return;
      }
      if (session.status === SESSION_UNAVAILABLE) {
        // Server unreachable: keep the session (and the cached admin, if any)
        // instead of logging out.
        finish(session.user, { unavailable: true });
        return;
      }

      clearAuthState();
      finish(null);
    })();

    return () => {
      mounted = false;
    };
  }, [pathname, paramsKey, retryCounter]);

  // The API client fires this when the session is rejected for good; dropping
  // the user unmounts the admin layout, which stops all admin polling.
  useEffect(() => {
    const handleAuthLost = () => setUser(null);
    window.addEventListener(AUTH_LOST_EVENT, handleAuthLost);
    return () => window.removeEventListener(AUTH_LOST_EVENT, handleAuthLost);
  }, []);

  useEffect(() => {
    if (initializing) return;
    if (connectionError) return;
    if (!user) {
      if (!maintenanceModeEnabled) {
        router.replace(
          `/account?view=login&redirect=${encodeURIComponent(currentHref)}`,
        );
      }
      return;
    }

    const role = (user?.role || "user").toLowerCase();
    if (role !== "admin") {
      router.replace(resolveFallbackPath());
    }
  }, [connectionError, currentHref, initializing, maintenanceModeEnabled, router, user]);

  if (initializing) return null;

  if (connectionError) {
    return (
      <section className="flex min-h-screen items-center justify-center px-4">
        <div className="max-w-sm text-center">
          <p className="text-sm text-slate-700">
            Sunucuya şu anda ulaşılamıyor. Oturumunuz açık; bağlantı düzelince tekrar deneyin.
          </p>
          <button
            type="button"
            onClick={() => {
              setInitializing(true);
              setConnectionError(false);
              setRetryCounter((value) => value + 1);
            }}
            className="mt-4 rounded-full border border-sky-200 bg-white px-4 py-2 text-sm font-semibold text-sky-800 hover:bg-sky-50"
          >
            Tekrar dene
          </button>
        </div>
      </section>
    );
  }

  if (!user) {
    if (!maintenanceModeEnabled) return null;

    return (
      <AdminLoginScreen
        onLogin={async () => {
          const me = await authApi.me().catch(() => null);
          if (!me || (me?.role || "").toLowerCase() !== "admin") {
            await authApi.logout();
            return;
          }
          setUserCache(me);
          setUser(me);
          if (typeof window !== "undefined") {
            window.location.replace(currentHref);
          }
        }}
      />
    );
  }

  if ((user?.role || "user").toLowerCase() !== "admin") return null;

  return <AdminLayout>{children}</AdminLayout>;
}
