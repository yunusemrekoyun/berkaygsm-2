#!/usr/bin/env bash
# Restore tooling for CepLife database backups.
#
#   ceplife-restore.sh list                      # dumps on the server
#   ceplife-restore.sh list-drive                # dumps on Google Drive
#   ceplife-restore.sh fetch <file>              # download a dump from Drive
#   ceplife-restore.sh drill [<file>]            # restore into a scratch database,
#                                                # compare counts, drop it again
#   ceplife-restore.sh restore <file> --target-db <name>
#        Restores into <name>. Restoring over the live database additionally
#        requires --overwrite-production and drops the existing collections.
#
# <file> is a path or a file name inside /srv/backups/ceplife/db.
set -Eeuo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
source "${script_dir}/lib.sh"

require_root
umask 077

mongo_uri="$(env_value MONGODB_URI)"
[[ -n "$mongo_uri" ]] || die "MONGODB_URI is not set in ${CEPLIFE_ENV_FILE}"
source_db="$(env_value BACKUP_DB_NAME)"
source_db="${source_db:-$(db_name_from_uri "$mongo_uri")}"
remote="$(env_value BACKUP_RCLONE_REMOTE)"

uri_conf="$(mktemp)"
trap 'rm -f "$uri_conf"' EXIT
printf 'uri: "%s"\n' "$mongo_uri" >"$uri_conf"

resolve_file() {
  local f="$1"
  [[ -f "$f" ]] || f="${BACKUP_DB_DIR}/$(basename "$f")"
  [[ -f "$f" ]] || die "dump not found: $1 (try: fetch)"
  if [[ -f "${f}.sha256" ]]; then
    (cd "$(dirname "$f")" && sha256sum -c --quiet "$(basename "$f").sha256") ||
      die "checksum mismatch: $f"
  fi
  printf '%s' "$f"
}

latest_local() {
  ls -1t "${BACKUP_DB_DIR}"/ceplife-db-*.archive.gz 2>/dev/null | head -n 1
}

mongo_eval() {
  require_cmd mongosh
  mongosh "$mongo_uri" --quiet --norc --eval "$1"
}

restore_into() {
  local file="$1" target="$2"; shift 2
  require_cmd mongorestore
  log "restoring $(basename "$file") -> database '${target}'"
  # `|| true` covers grep only: with pipefail the pipeline's status is
  # mongorestore's, so a failed restore is reported instead of exiting 0.
  if ! mongorestore --config="$uri_conf" --archive="$file" --gzip \
      --nsInclude="${source_db}.*" \
      --nsFrom="${source_db}.*" --nsTo="${target}.*" \
      "$@" 2>&1 | { grep -iE "document\(s\) restored|error|failed" || true; }; then
    die "mongorestore FAILED for database '${target}'; it may be partly restored (with --drop, collections may be missing). For the live DB, restore the safety dump just taken in ${BACKUP_DB_DIR}."
  fi
}

cmd="${1:-}"; shift || true
case "$cmd" in
  list)
    ls -lh "${BACKUP_DB_DIR}"/ceplife-db-*.archive.gz 2>/dev/null || echo "no local dumps"
    ;;
  list-drive)
    [[ -n "$remote" ]] || die "BACKUP_RCLONE_REMOTE is not set"
    rclone lsl "${remote}/db" --include 'ceplife-db-*.archive.gz' | sort -k2,3
    ;;
  fetch)
    [[ -n "${1:-}" ]] || die "usage: fetch <file>"
    [[ -n "$remote" ]] || die "BACKUP_RCLONE_REMOTE is not set"
    name="$(basename "$1")"
    rclone copy "${remote}/db/${name}" "$BACKUP_DB_DIR"
    rclone copy "${remote}/db/${name}.sha256" "$BACKUP_DB_DIR" || true
    resolve_file "$name" >/dev/null
    log "fetched ${BACKUP_DB_DIR}/${name}"
    ;;
  drill)
    file="$(resolve_file "${1:-$(latest_local)}")"
    drill_db="ceplife_restore_drill"
    restore_into "$file" "$drill_db" --drop
    log "comparing document counts (${source_db} vs ${drill_db})"
    mongo_eval "
      const src = db.getSiblingDB('${source_db}'), dst = db.getSiblingDB('${drill_db}');
      let diff = 0;
      for (const c of dst.getCollectionNames()) {
        const a = src.getCollection(c).estimatedDocumentCount();
        const b = dst.getCollection(c).countDocuments();
        if (a !== b) { diff++; print('DIFF ' + c + ': live=' + a + ' restored=' + b); }
      }
      print('collections restored: ' + dst.getCollectionNames().length + ', differing: ' + diff);
      dst.dropDatabase();
      print('drill database dropped');
    "
    log "drill finished (small differences are expected if the site took orders since the dump)"
    ;;
  restore)
    file="$(resolve_file "${1:-}")"; shift
    target=""; overwrite=false
    while [[ $# -gt 0 ]]; do
      case "$1" in
        --target-db) target="${2:-}"; shift 2 ;;
        --overwrite-production) overwrite=true; shift ;;
        *) die "unknown option: $1" ;;
      esac
    done
    [[ -n "$target" ]] || die "--target-db is required"
    if [[ "$target" == "$source_db" ]]; then
      [[ "$overwrite" == true ]] ||
        die "target is the live database '${source_db}'; add --overwrite-production to confirm"
      log "taking a safety dump of the current live data first"
      "${script_dir}/ceplife-backup.sh" --local
      restore_into "$file" "$target" --drop
    else
      restore_into "$file" "$target"
    fi
    ;;
  *)
    sed -n '2,15p' "$0"
    exit 1
    ;;
esac
