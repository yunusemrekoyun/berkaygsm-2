#!/usr/bin/env bash
# Calls the site's MNG shipment sync (/api/cron/mng-sync) once. Run by the
# ceplife-mng-sync.timer (every 30 minutes).
#
# Settings come from /srv/ceplife/shared/.env, read line by line (never
# sourced):
#   CRON_SECRET (or MNG_CRON_SECRET)  bearer secret, required
#   MNG_SYNC_URL                      default https://www.ceplife.com/api/cron/mng-sync
#
# Failures the app cannot report itself (app down, secret missing or not
# deployed) are counted in $CEPLIFE_STATE_DIR/mng-sync.fails; after
# FAIL_THRESHOLD failures in a row the owner gets one mail a day until a run
# succeeds. An HTTP 502 with a JSON summary means the app ran and already
# alerted, so it is not counted.
set -Eeuo pipefail

CEPLIFE_ENV_FILE="${CEPLIFE_ENV_FILE:-/srv/ceplife/shared/.env}"
CEPLIFE_STATE_DIR="${CEPLIFE_STATE_DIR:-/var/lib/ceplife-ops}"
FAIL_THRESHOLD=4
script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# Last value the env file gives KEY ("KEY=..." or "export KEY=..."), without
# surrounding quotes or a Windows line ending.
env_value() {
  local key="$1"
  [[ -r "$CEPLIFE_ENV_FILE" ]] || return 0
  sed -n -E "s/^(export[[:space:]]+)?${key}=//p" "$CEPLIFE_ENV_FILE" | tail -n 1 |
    tr -d '\r' | sed -E "s/^\"(.*)\"\$/\\1/; s/^'(.*)'\$/\\1/"
}

log() {
  printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*"
}

fails_file="${CEPLIFE_STATE_DIR}/mng-sync.fails"
notified_file="${CEPLIFE_STATE_DIR}/mng-sync.notified"

record_failure() {
  local reason="$1" count
  mkdir -p "$CEPLIFE_STATE_DIR"
  count="$(cat "$fails_file" 2>/dev/null || echo 0)"
  [[ "$count" =~ ^[0-9]+$ ]] || count=0
  count=$((count + 1))
  printf '%s\n' "$count" >"$fails_file"
  log "mng-sync: failure ${count} in a row (${reason})" >&2

  local today
  today="$(date '+%Y-%m-%d')"
  if ((count >= FAIL_THRESHOLD)) && [[ "$(cat "$notified_file" 2>/dev/null || true)" != "$today" ]]; then
    if CEPLIFE_ENV_FILE="$CEPLIFE_ENV_FILE" "${script_dir}/notify-failure.sh" \
      "ceplife-mng-sync.service" "${count} çalıştırmadır başarısız: ${reason}"; then
      printf '%s\n' "$today" >"$notified_file"
    fi
  fi
}

record_success() {
  rm -f "$fails_file" "$notified_file"
}

secret="$(env_value CRON_SECRET)"
secret="${secret:-$(env_value MNG_CRON_SECRET)}"
url="$(env_value MNG_SYNC_URL)"
url="${url:-https://www.ceplife.com/api/cron/mng-sync}"

if [[ -z "$secret" ]]; then
  record_failure "CRON_SECRET ${CEPLIFE_ENV_FILE} içinde yok"
  exit 1
fi

# The secret goes through a 600 file, not the command line (visible in ps).
header_file="$(mktemp)"
body_file="$(mktemp)"
trap 'rm -f "$header_file" "$body_file"' EXIT
chmod 600 "$header_file"
printf 'Authorization: Bearer %s\n' "$secret" >"$header_file"

status="$(curl --silent --show-error --max-time 90 --request POST \
  --header @"$header_file" --output "$body_file" --write-out '%{http_code}' \
  "$url" || true)"
status="${status:-000}"

log "mng-sync: HTTP ${status} $(head -c 500 "$body_file" 2>/dev/null || true)"

if [[ "$status" == "200" ]]; then
  record_success
  exit 0
fi
if [[ "$status" == "502" ]] && grep -q '"aborted"' "$body_file" 2>/dev/null; then
  # The app reached MNG and alerted the owner itself.
  exit 1
fi
record_failure "HTTP ${status}"
exit 1
