#!/usr/bin/env node
/**
 * Tek seferlik onarım: status "expired"/"failed" olup stockReservation.state
 * hâlâ "reserved" kalan Paynet oturumlarının stoğunu iade eder.
 *
 * Varsayılan olarak DRY-RUN çalışır; yalnızca --apply verilirse yazma yapar.
 *
 *   node ops/maintenance/release-leaked-reservations.mjs            # rapor
 *   node ops/maintenance/release-leaked-reservations.mjs --apply    # iade et
 *
 * Sunucuda: docs/operations/deploy.md, "One-time maintenance scripts".
 */
import process from "process";
import mongoose from "mongoose";
import {
  bootstrapRuntime,
  parseBooleanArg,
  parseCliArgs,
  parsePositiveInt,
  printScriptHeader,
} from "../media/shared.mjs";

function printHelp() {
  console.log(`Usage: node ops/maintenance/release-leaked-reservations.mjs [options]

Options:
  --env <path>     Env file path
  --limit <n>      Max sessions to inspect (default 500)
  --apply          Actually release stock (default: dry-run)
  --help           Show this help
`);
}

async function main() {
  const args = parseCliArgs();
  if (args.help) {
    printHelp();
    return;
  }

  const apply = parseBooleanArg(args.apply, false);
  const limit = parsePositiveInt(args.limit, 500);
  const { envFile } = await bootstrapRuntime({ envFile: args.env });

  printScriptHeader("Release leaked Paynet stock reservations", {
    envFile: envFile || "(none)",
    mode: apply ? "APPLY" : "dry-run",
    limit,
  });

  // Env yüklendikten sonra import et (servisler env'i modül yüklenirken okuyabilir).
  const { releaseLeakedPaynetReservations } = await import(
    "../../src/server/services/paynetSessionLifecycle.js"
  );

  const report = await releaseLeakedPaynetReservations({ dryRun: !apply, limit });

  for (const candidate of report.candidates) {
    const items = candidate.entries
      .map((entry) =>
        [entry.productId, entry.color, entry.size, entry.attribute]
          .filter(Boolean)
          .join("/") + ` x${entry.qty}`
      )
      .join(", ");
    console.log(
      `${candidate.referanceNo || candidate.id} [${candidate.status}] ${items || "(no entries)"}`
    );
  }

  console.log(
    JSON.stringify(
      {
        dryRun: report.dryRun,
        candidates: report.candidates.length,
        released: report.released,
        skipped: report.skipped,
        failed: report.failed,
      },
      null,
      2
    )
  );

  if (report.dryRun && report.candidates.length) {
    console.log("Dry-run: nothing changed. Re-run with --apply to release stock.");
  }
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await mongoose.disconnect().catch(() => {});
  });
