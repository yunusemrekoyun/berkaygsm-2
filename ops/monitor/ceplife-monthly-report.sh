#!/usr/bin/env bash
# Asks the app to send last month's report e-mail (GET /api/cron/monthly-report).
# Run by ceplife-monthly-report.timer on the 1st of each month at 09:00
# Europe/Istanbul. The endpoint is idempotent per month, so a retry or a
# manual run never sends twice; pass "force" to send again on purpose.
#
#   /opt/ceplife-ops/monitor/ceplife-monthly-report.sh            # normal run
#   /opt/ceplife-ops/monitor/ceplife-monthly-report.sh force      # send again
set -Euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
source "${script_dir}/lib.sh"

secret="$(env_value CRON_SECRET)"
secret="${secret:-$(env_value MNG_CRON_SECRET)}"
if [[ -z "$secret" ]]; then
  log "monthly-report: CRON_SECRET (or MNG_CRON_SECRET) missing in ${CEPLIFE_ENV_FILE}" >&2
  exit 1
fi

query=""
[[ "${1:-}" == "force" ]] && query="?force=1"

# The header goes through a root-only file so the secret is not visible in ps.
header="$(mktemp)"
out="$(mktemp)"
trap 'rm -f "$header" "$out"' EXIT
chmod 600 "$header"
printf 'Authorization: Bearer %s\n' "$secret" >"$header"

code="$(curl -s -o "$out" -w '%{http_code}' --max-time 180 \
  --resolve "${PUBLIC_HOST}:443:127.0.0.1" -H "@${header}" \
  "https://${PUBLIC_HOST}/api/cron/monthly-report${query}" || true)"

log "monthly-report: HTTP ${code} $(head -c 300 "$out")"
[[ "$code" == "200" ]]
