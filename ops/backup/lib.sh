#!/usr/bin/env bash
# Shared helpers for the CepLife backup scripts. Sourced, never run directly.
#
# All settings come from the application's single env file
# (/srv/ceplife/shared/.env). It is read line by line, never sourced, so values
# with shell characters cannot execute anything.

CEPLIFE_ENV_FILE="${CEPLIFE_ENV_FILE:-/srv/ceplife/shared/.env}"
BACKUP_ROOT="${BACKUP_ROOT:-/srv/backups/ceplife}"
BACKUP_DB_DIR="${BACKUP_ROOT}/db"
BACKUP_STATE_DIR="${BACKUP_ROOT}/state"
MEDIA_ROOT_DIR_DEFAULT="/srv/ceplife/media"

# Last value the env file gives KEY, without surrounding quotes.
env_value() {
  local key="$1"
  [[ -r "$CEPLIFE_ENV_FILE" ]] || return 0
  sed -n "s/^${key}=//p" "$CEPLIFE_ENV_FILE" | tail -n 1 |
    sed -E "s/^\"(.*)\"\$/\\1/; s/^'(.*)'\$/\\1/"
}

# Database name from a MongoDB URI path; Mongo's default "test" when absent.
db_name_from_uri() {
  local uri="$1" name
  name="$(printf '%s' "$uri" | sed -E 's#^mongodb(\+srv)?://[^/]+/?##; s#\?.*$##')"
  printf '%s' "${name:-test}"
}

log() {
  printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*"
}

die() {
  log "ERROR: $*" >&2
  exit 1
}

require_root() {
  [[ "${EUID}" -eq 0 ]] || die "run as root"
}

require_cmd() {
  command -v "$1" >/dev/null 2>&1 || die "missing command: $1 (run ops/backup/install.sh)"
}
