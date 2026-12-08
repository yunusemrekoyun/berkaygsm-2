import { NextResponse } from "next/server";
import { findRoute } from "./apiRoutes.js";
import { errorResponse, runHandlers } from "./adapter.js";
import { generalLimiter } from "./rateLimiters.js";
import { connectDB } from "./config/db.js";
import { serviceUnavailable } from "./errors.js";
import { registerProcessHooks } from "./errorReporter.js";
import { kickPaynetSessionMaintenance } from "./services/paynetSessionMaintenanceService.js";
import {
  flushPendingStorefrontInvalidations,
  invalidateAfterApiWrite,
} from "./services/storefrontCache.js";

registerProcessHooks();

export async function handleApi(request, context = {}) {
  let routeLabel = null;
  try {
    const paramsSource = context?.params;
    const resolvedParams =
      paramsSource && typeof paramsSource.then === "function"
        ? await paramsSource
        : paramsSource;
    const pathSegments = Array.isArray(resolvedParams?.path)
      ? resolvedParams.path
      : [];

    const match = findRoute(request.method, pathSegments);
    if (!match) {
      return NextResponse.json({ message: "Bulunamadı" }, { status: 404 });
    }
    routeLabel = `/${match.path.join("/")}`;

    try {
      await connectDB();
    } catch (error) {
      const unavailable = serviceUnavailable(undefined, {
        code: "DB_UNAVAILABLE",
        cause: error,
      });
      unavailable.stack = error?.stack || unavailable.stack;
      unavailable.message = `${error?.name || "Error"}: ${error?.message || "connectDB failed"}`;
      return errorResponse(unavailable, buildContext(request, routeLabel));
    }
    void kickPaynetSessionMaintenance();

    const response = await runHandlers(request, {
      params: match.params,
      preHandlers: [match.options?.generalLimiter || generalLimiter],
      handlers: match.handlers,
      bodyType: match.options?.body || "auto",
      upload: match.options?.upload || null,
      route: routeLabel,
    });
    invalidateAfterApiWrite({
      method: request.method,
      path: match.path,
      status: response?.status,
    });
    // Stock released by background timers could not expire the cache there.
    flushPendingStorefrontInvalidations();
    return response;
  } catch (error) {
    // Last line of defence: anything escaping runHandlers.
    return errorResponse(error, buildContext(request, routeLabel));
  }
}

function buildContext(request, routeLabel) {
  let path = "";
  try {
    path = new URL(request.url).pathname;
  } catch {
    path = "";
  }
  return { method: request.method, route: routeLabel || path, path };
}
