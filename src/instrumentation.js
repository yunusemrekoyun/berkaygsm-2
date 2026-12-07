// Runs once when the Next.js server process starts.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  if (String(process.env.PAYNET_MAINTENANCE_TIMER || "").toLowerCase() === "off") return;

  // Payment session expiry and re-checks must not depend on site traffic.
  const { startPaynetMaintenanceTimer } = await import(
    "./server/services/paynetSessionMaintenanceService.js"
  );
  startPaynetMaintenanceTimer();
}
