#!/usr/bin/env bash
# Daily CepLife backup: MongoDB dump to a root-only directory on the server,
# then a copy of the dump and the media folder to Google Drive (rclone).
#
#   ceplife-backup.sh            # full run (systemd timer, 04:00 Europe/Istanbul)
#   ceplife-backup.sh --local    # dump only, no Drive upload (used before deploys)
#
# Settings (all optional, read from /srv/ceplife/shared/.env):
#   BACKUP_RCLONE_REMOTE   rclone target, e.g. "ceplife-drive:CepLife-Yedek".
#                          When unset the Drive step is skipped and logged.
#   BACKUP_LOCAL_KEEP_DAYS days of dumps kept on the server (default 30)
#   BACKUP_REMOTE_KEEP_DAYS days of dumps kept on Drive (default 90)
#   BACKUP_DB_NAME         database to dump (default: from MONGODB_URI, else "test")
set -Eeuo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
source "${script_dir}/lib.sh"

trap 'log "backup FAILED at line ${LINENO}"' ERR

mode="full"
[[ "${1:-}" == "--local" ]] && mode="local"

require_root
require_cmd mongodump
umask 077

install -d -m 700 "$BACKUP_ROOT" "$BACKUP_DB_DIR" "$BACKUP_STATE_DIR"

# One run at a time (timer and a pre-deploy dump may overlap).
exec 9>"${BACKUP_STATE_DIR}/lock"
flock -w 600 9 || die "another backup is still running"

mongo_uri="$(env_value MONGODB_URI)"
[[ -n "$mongo_uri" ]] || die "MONGODB_URI is not set in ${CEPLIFE_ENV_FILE}"
db_name="$(env_value BACKUP_DB_NAME)"
db_name="${db_name:-$(db_name_from_uri "$mongo_uri")}"
local_keep="$(env_value BACKUP_LOCAL_KEEP_DAYS)"; local_keep="${local_keep:-30}"
remote_keep="$(env_value BACKUP_REMOTE_KEEP_DAYS)"; remote_keep="${remote_keep:-90}"
remote="$(env_value BACKUP_RCLONE_REMOTE)"
media_dir="$(env_value MEDIA_ROOT_DIR)"; media_dir="${media_dir:-$MEDIA_ROOT_DIR_DEFAULT}"

stamp="$(date +%Y%m%d-%H%M%S)"
dump_file="${BACKUP_DB_DIR}/ceplife-db-${stamp}.archive.gz"

# --- 1. Database dump ---------------------------------------------------------
log "dumping database '${db_name}'"
started=$(date +%s)
# The URI goes through a config file, not argv, so it never shows up in ps.
uri_conf="$(mktemp)"
trap 'rm -f "$uri_conf"' EXIT
printf 'uri: "%s"\n' "$mongo_uri" >"$uri_conf"
mongodump --config="$uri_conf" --db="$db_name" \
  --archive="${dump_file}.part" --gzip --quiet
rm -f "$uri_conf"

[[ -s "${dump_file}.part" ]] || die "dump is empty"
gzip -t "${dump_file}.part" || die "dump is not a valid gzip archive"
mv "${dump_file}.part" "$dump_file"
sha256sum "$dump_file" | sed "s#  .*/#  #" >"${dump_file}.sha256"
size="$(du -h "$dump_file" | cut -f1)"
log "dump ok: ${dump_file} (${size}, $(( $(date +%s) - started ))s)"

# Local retention.
find "$BACKUP_DB_DIR" -maxdepth 1 -type f -name 'ceplife-db-*' -mtime +"$local_keep" -delete
date -Is >"${BACKUP_STATE_DIR}/last-dump"

if [[ "$mode" == "local" ]]; then
  log "local mode: Drive upload skipped"
  exit 0
fi

# --- 2. Google Drive copy -----------------------------------------------------
if [[ -z "$remote" ]]; then
  # No Drive configured (optional): the local dump is the whole run, so record
  # it as a success; otherwise the host monitor reports "no backup" forever.
  log "BACKUP_RCLONE_REMOTE is not set; Drive upload skipped"
  date -Is >"${BACKUP_STATE_DIR}/last-success"
  log "backup complete (local only)"
  exit 0
fi
require_cmd rclone

rclone_opts=(--retries 5 --low-level-retries 10 --stats 0 --log-level NOTICE)

log "uploading dump to ${remote}/db"
rclone copy "${rclone_opts[@]}" "$dump_file" "${remote}/db"
rclone copy "${rclone_opts[@]}" "${dump_file}.sha256" "${remote}/db"
rclone check "${rclone_opts[@]}" --one-way --include "$(basename "$dump_file")" \
  "$BACKUP_DB_DIR" "${remote}/db"

if [[ -d "$media_dir" ]]; then
  log "copying media to ${remote}/media"
  # copy, not sync: a file deleted on the server stays on Drive.
  rclone copy "${rclone_opts[@]}" --transfers 4 "$media_dir" "${remote}/media"
fi

rclone delete "${rclone_opts[@]}" --min-age "${remote_keep}d" \
  --include 'ceplife-db-*' "${remote}/db"

date -Is >"${BACKUP_STATE_DIR}/last-success"
log "backup complete"
