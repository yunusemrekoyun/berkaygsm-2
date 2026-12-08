#!/usr/bin/env node
/**
 * One-off clean-up for visit tracking data (plan items H2/F6).
 *
 * - Drops the old VisitEvent indexes (single-field sessionId, visitorId,
 *   path, source, device, country, isEntry and the old dedupe/visitor
 *   compounds) and creates the current ones, including the 400-day TTL.
 *   Creating the TTL index makes MongoDB delete visits older than 400 days
 *   in the background.
 * - Truncates stored IPs (IPv4 /24, IPv6 /48) and replaces the raw user agent
 *   with a browser family.
 *
 * Dry-run by default; only --apply writes.
 *
 *   node ops/maintenance/anonymize-visit-events.mjs            # report
 *   node ops/maintenance/anonymize-visit-events.mjs --apply    # change
 *
 * Full steps: docs/operations/deploy.md, "One-time maintenance scripts".
 * On the server: .dockerignore leaves ops/ out of the image, so mount it from
 * the release checkout. The shared .env is mounted as a file (not passed with
 * --env-file) because the script parses its quoted values itself.
 *
 *   cd /path/to/release/checkout
 *   docker buildx build --builder ceplife-builder --load --target builder -t ceplife-ops .
 *   docker run --rm \
 *     -v "$PWD/ops:/app/ops:ro" \
 *     -v /srv/ceplife/shared/.env:/srv/ceplife/shared/.env:ro \
 *     ceplife-ops node ops/maintenance/anonymize-visit-events.mjs
 *   # review the report, then run the same command with --apply
 *   # (add --network host to docker run if MONGODB_URI points at the host)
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
  console.log(`Usage: node ops/maintenance/anonymize-visit-events.mjs [options]

Options:
  --env <path>       Env file path
  --batch <n>        Bulk write batch size (default 1000)
  --apply            Actually drop indexes and update records (default: dry-run)
  --help             Show this help
`);
}

async function main() {
  const args = parseCliArgs();
  if (args.help) {
    printHelp();
    return;
  }

  const apply = parseBooleanArg(args.apply, false);
  const batchSize = parsePositiveInt(args.batch, 1000);
  const { envFile } = await bootstrapRuntime({ envFile: args.env });

  printScriptHeader("Anonymise visit events and clean up indexes", {
    envFile: envFile || "(none)",
    mode: apply ? "APPLY" : "dry-run",
    batchSize,
  });

  const { cleanupVisitIndexes, anonymizeLegacyVisits } = await import(
    "../../src/server/services/visitDataMaintenance.js"
  );

  const indexPlan = await cleanupVisitIndexes({ dryRun: !apply });
  console.log(
    `Indexes to drop: ${indexPlan.drop.length ? indexPlan.drop.join(", ") : "(none)"}`
  );
  console.log(
    `Indexes to create: ${indexPlan.missing.length ? indexPlan.missing.join(", ") : "(none)"}`
  );

  const report = await anonymizeLegacyVisits({ dryRun: !apply, batchSize });
  console.log(JSON.stringify({ indexes: indexPlan, records: report }, null, 2));

  if (!apply) {
    console.log("Dry-run: nothing changed. Re-run with --apply to write.");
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
