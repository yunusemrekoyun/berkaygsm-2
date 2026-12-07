"use client";

import { useEffect, useMemo } from "react";
import { usePathname, useSearchParams } from "next/navigation";

const NOT_REMEMBERED_PATHS = ["/reset-password", "/forgot-password"];

export default function RouteMemory() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const query = useMemo(
    () => (searchParams ? searchParams.toString() : ""),
    [searchParams]
  );

  useEffect(() => {
    if (!pathname) return;
    const href = query ? `${pathname}?${query}` : pathname;
    if (href.startsWith("/admin")) return;
    // Password pages carry one-time reset tokens; never keep them around.
    if (NOT_REMEMBERED_PATHS.some((path) => pathname.startsWith(path))) return;
    try {
      window.sessionStorage.setItem("lastPublicPath", href);
    } catch {
      /* ignore */
    }
  }, [pathname, query]);

  return null;
}
