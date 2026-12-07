#!/usr/bin/env bash
# Calls the site's MNG shipment sync (/api/cron/mng-sync) once. Run by the
# ceplife-mng-sync.timer (every 30 minutes).
#
# Settings come from /srv/ceplife/shared/.env, read line by line (never
# sourced):
#   CRON_SECRET (or MNG_CRON_SECRET)  bearer secret, required
#   MNG_SYNC_URL                      default https://www.ceplife.com/api/cron/mng-sync
set -Eeuo pipefail

CEPLIFE_ENV_FILE="${CEPLIFE_ENV_FILE:-/srv/ceplife/shared/.env}"

# Last value the env file gives KEY, without surrounding quotes.
env_value() {
  local key="$1"
  [[ -r "$CEPLIFE_ENV_FILE" ]] || return 0
  sed -n "s/^${key}=//p" "$CEPLIFE_ENV_FILE" | tail -n 1 |
    sed -E "s/^\"(.*)\"\$/\\1/; s/^'(.*)'\$/\\1/"
}

log() {
  printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*"
}

secret="$(env_value CRON_SECRET)"
secret="${secret:-$(env_value MNG_CRON_SECRET)}"
url="$(env_value MNG_SYNC_URL)"
url="${url:-https://www.ceplife.com/api/cron/mng-sync}"

if [[ -z "$secret" ]]; then
  log "mng-sync: CRON_SECRET missing in ${CEPLIFE_ENV_FILE}" >&2
  exit 1
fi

# The secret goes through a 600 file, not the command line (visible in ps).
header_file="$(mktemp)"
body_file="$(mktemp)"
trap 'rm -f "$header_file" "$body_file"' EXIT
chmod 600 "$header_file"
printf 'Authorization: Bearer %s\n' "$secret" >"$header_file"

status="$(curl --silent --show-error --max-time 150 --request POST \
  --header @"$header_file" --output "$body_file" --write-out '%{http_code}' \
  "$url" || true)"

log "mng-sync: HTTP ${status:-000} $(head -c 500 "$body_file" 2>/dev/null || true)"
[[ "$status" == "200" ]]
