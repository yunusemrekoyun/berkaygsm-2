#!/usr/bin/env bash
# Shared helpers for the server-side deploy scripts. Sourced, never run.
#
# Layout on the VPS:
#   /srv/ceplife/app                 git checkout of main (built from here)
#   /srv/ceplife/shared/.env         the single env file (source of truth)
#   /srv/ceplife/deploy/             root-only: rendered env files, state, logs
#   /etc/nginx/conf.d/ceplife-upstream.conf   which port nginx sends traffic to
#
# Slots: "pm2" (legacy process on :3000), "blue" (:3001), "green" (:3002).

CEPLIFE_ROOT="/srv/ceplife"
APP_DIR="${CEPLIFE_ROOT}/app"
ENV_FILE="${CEPLIFE_ROOT}/shared/.env"
DEPLOY_DIR="${CEPLIFE_ROOT}/deploy"
STATE_DIR="${DEPLOY_DIR}/state"
LOG_DIR="${DEPLOY_DIR}/logs"
MEDIA_DIR="${CEPLIFE_ROOT}/media"
TMP_DIR="${CEPLIFE_ROOT}/tmp"
UPSTREAM_FILE="/etc/nginx/conf.d/ceplife-upstream.conf"
IMAGE_REPO="ceplife-web"
BUILDER="ceplife-builder"
APP_UID=999
APP_GID=988
PUBLIC_HOST="www.ceplife.com"
BACKUP_SCRIPT="/opt/ceplife-ops/backup/ceplife-backup.sh"

log() { printf '%s %s\n' "$(date '+%H:%M:%S')" "$*"; }
die() { log "HATA: $*" >&2; exit 1; }

require_root() { [[ "${EUID}" -eq 0 ]] || die "root olarak çalıştırılmalı"; }

slot_port() {
  case "$1" in
    pm2) echo 3000 ;; blue) echo 3001 ;; green) echo 3002 ;;
    *) die "bilinmeyen slot: $1" ;;
  esac
}

other_slot() { [[ "$1" == "blue" ]] && echo green || echo blue; }

container_name() { echo "ceplife-$1"; }

container_exists() { [[ -n "$(docker ps -aq --filter "name=^/$(container_name "$1")$")" ]]; }

# Slot nginx currently sends traffic to, read from the upstream file.
active_slot() {
  local port
  port="$(sed -nE 's/^[[:space:]]*server[[:space:]]+127\.0\.0\.1:([0-9]+).*/\1/p' "$UPSTREAM_FILE" 2>/dev/null | head -n1)"
  case "$port" in
    3000) echo pm2 ;; 3001) echo blue ;; 3002) echo green ;;
    *) die "upstream dosyası okunamadı: ${UPSTREAM_FILE}" ;;
  esac
}

# The config nginx actually loads must send the site through ceplife_app and
# nowhere directly to an app port. Otherwise switching the upstream would not
# move traffic, and stopping the old slot would take the site down.
assert_vhosts_use_upstream() {
  local conf
  conf="$(nginx -T 2>/dev/null)" || die "nginx -T çalışmadı"
  grep -Eq 'proxy_pass[[:space:]]+http://ceplife_app[[:space:];/]' <<<"$conf" \
    || die "hiçbir aktif vhost ceplife_app upstream'ini kullanmıyor"
  if grep -Eq 'proxy_pass[[:space:]]+https?://(127\.0\.0\.1|localhost|\[::1\]):300[0-2]' <<<"$conf"; then
    die "aktif nginx ayarında hâlâ doğrudan :3000-3002 proxy_pass var"
  fi
}

# Point nginx at a slot. Validates with nginx -t and restores the previous
# file if the new config is rejected or the reload fails.
switch_upstream() {
  local slot="$1" port tmp backup
  port="$(slot_port "$slot")"
  tmp="$(mktemp "${UPSTREAM_FILE}.XXXXXX")"
  backup="${DEPLOY_DIR}/upstream.prev.conf"
  cp -p "$UPSTREAM_FILE" "$backup"
  cat >"$tmp" <<EOF
# Managed by ops/deploy. Active slot: ${slot}
upstream ceplife_app {
    server 127.0.0.1:${port};
}
EOF
  chmod 644 "$tmp"
  mv -f "$tmp" "$UPSTREAM_FILE"
  if ! nginx -t -q 2>/dev/null || ! systemctl reload nginx; then
    cp -p "$backup" "$UPSTREAM_FILE"
    nginx -t -q && systemctl reload nginx
    die "nginx yeni upstream'i kabul etmedi; eski hali geri yüklendi"
  fi
  log "nginx trafiği artık ${slot} (:${port}) slotunda"
}

# Parse the env file the way a shell would for simple KEY=value lines:
# surrounding single/double quotes are removed. Anything else (export, $(...),
# multi-line values) is refused so no value is ever silently altered.
# Usage: read_env_pairs <file>   -> prints KEY<TAB>value lines
read_env_pairs() {
  python3 -I - "$1" <<'PY'
import re, sys
out = []
for n, raw in enumerate(open(sys.argv[1], encoding="utf-8"), 1):
    line = raw.rstrip("\n")
    if not line.strip() or line.lstrip().startswith("#"):
        continue
    m = re.match(r"^([A-Za-z_][A-Za-z0-9_]*)=(.*)$", line)
    if not m:
        sys.exit(f"env satır {n}: KEY=value biçiminde değil")
    key, val = m.group(1), m.group(2)
    if len(val) >= 2 and val[0] == val[-1] and val[0] in "\"'":
        val = val[1:-1]
    elif val and val[0] in "\"'":
        sys.exit(f"env satır {n} ({key}): kapanmayan tırnak")
    if "\t" in val or "\n" in val:
        sys.exit(f"env satır {n} ({key}): desteklenmeyen karakter")
    out.append(f"{key}\t{val}")
print("\n".join(out))
PY
}

# Writes the two files the deploy needs, both root-only (600):
#   container.env  runtime env for `docker run --env-file` (no quotes; keys the
#                  deploy sets itself are left out so they cannot conflict)
#   build.env      only the public build-time keys, shell-quoted, for the
#                  BuildKit secret the Dockerfile sources
render_env_files() {
  local pairs
  pairs="$(read_env_pairs "$ENV_FILE")" || die "env dosyası okunamadı (${ENV_FILE})"
  install -d -m 700 "$DEPLOY_DIR"
  (
    umask 077
    printf '%s\n' "$pairs" |
      awk -F'\t' '$1 !~ /^(HOSTNAME|PORT|NODE_ENV|TRUST_PROXY_IP_HEADERS|MEDIA_ROOT_DIR|MEDIA_TMP_DIR|BACKUP_.*)$/ { print $1 "=" substr($0, length($1) + 2) }' \
        >"${DEPLOY_DIR}/container.env"
    printf '%s\n' "$pairs" |
      awk -F'\t' '$1 ~ /^(NEXT_PUBLIC_.*|CLOUDINARY_CLOUD_NAME|MEDIA_PUBLIC_BASE_URL)$/ {
        v = substr($0, length($1) + 2); gsub(/\047/, "\047\\\047\047", v); print $1 "=\047" v "\047" }' |
      sort >"${DEPLOY_DIR}/build.env"
  )
  chmod 600 "${DEPLOY_DIR}/container.env" "${DEPLOY_DIR}/build.env"
}

# Media and tmp are bind-mounted; the app user must be able to write them.
check_app_dirs() {
  local d
  for d in "$MEDIA_DIR" "$TMP_DIR"; do
    [[ -d "$d" ]] || install -d -o "$APP_UID" -g "$APP_GID" -m 755 "$d"
    setpriv --reuid="$APP_UID" --regid="$APP_GID" --clear-groups test -w "$d" \
      || die "$d, ${APP_UID}:${APP_GID} tarafından yazılamıyor"
  done
}

# Start the app image in a slot (removes whatever was in that slot first).
# Created with --restart no: a slot only gets a restart policy once it serves
# traffic (promote_slot), so a half-finished deploy never returns after reboot.
run_slot() {
  local slot="$1" image="$2" port name
  port="$(slot_port "$slot")"; name="$(container_name "$slot")"
  docker rm -f "$name" >/dev/null 2>&1 || true
  docker run -d --name "$name" \
    --restart no --init \
    --user "${APP_UID}:${APP_GID}" \
    -p "127.0.0.1:${port}:3000" \
    --env-file "${DEPLOY_DIR}/container.env" \
    -e NODE_ENV=production -e PORT=3000 -e HOSTNAME=0.0.0.0 \
    -e TRUST_PROXY_IP_HEADERS=true \
    -e MEDIA_ROOT_DIR="${MEDIA_DIR}" -e MEDIA_TMP_DIR="${TMP_DIR}" \
    -e NODE_OPTIONS=--max-old-space-size=1024 \
    -v "${MEDIA_DIR}:${MEDIA_DIR}" -v "${TMP_DIR}:${TMP_DIR}" \
    --memory 1500m --memory-swap 1500m --cpu-shares 2048 \
    --stop-timeout 15 \
    --log-driver json-file --log-opt max-size=10m --log-opt max-file=5 \
    --label "ceplife.slot=${slot}" \
    "$image" >/dev/null
}

promote_slot() { docker update --restart unless-stopped "$(container_name "$1")" >/dev/null; }

# Stop a slot and make sure it stays down after a reboot.
retire_slot() {
  local name; name="$(container_name "$1")"
  docker update --restart no "$name" >/dev/null 2>&1 || true
  docker stop "$name" >/dev/null 2>&1 || true
}

# Wait until the slot answers /api/health with the DB up and / with 200.
wait_healthy() {
  local port="$1" tries="${2:-60}" i body code
  for ((i = 1; i <= tries; i++)); do
    body="$(curl -s --max-time 5 "http://127.0.0.1:${port}/api/health" 2>/dev/null || true)"
    if [[ "$body" == *'"ok":true'* ]]; then
      code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 20 "http://127.0.0.1:${port}/" || true)"
      [[ "$code" == "200" ]] && return 0
    fi
    sleep 2
  done
  return 1
}

# Check the public site through nginx (TLS, real vhost) on this machine.
public_check() {
  local code
  code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 20 \
    --resolve "${PUBLIC_HOST}:443:127.0.0.1" "https://${PUBLIC_HOST}/api/health" || true)"
  [[ "$code" == "200" ]]
}

port_answers() { curl -s -o /dev/null --max-time 3 "http://127.0.0.1:$1/" 2>/dev/null; }

# --- legacy PM2 process (only until the first deploy has settled) ------------
pm2_cmd() {
  local path
  path="$(systemctl show -p Environment --value pm2-ceplife.service 2>/dev/null | tr ' ' '\n' | sed -n 's/^PATH=//p')"
  sudo -u ceplife -H env PM2_HOME=/home/ceplife/.pm2 PATH="${path:-/usr/local/bin:/usr/bin:/bin}" pm2 "$@"
}

pm2_up() {
  systemctl enable --now pm2-ceplife.service >/dev/null 2>&1 || true
  pm2_cmd describe ceplife-web >/dev/null 2>&1 || die "PM2'de ceplife-web kaydı yok"
  pm2_cmd restart ceplife-web >/dev/null || die "PM2 süreci başlatılamadı"
  pm2_cmd save --force >/dev/null 2>&1 || true
}

pm2_down() {
  pm2_cmd stop ceplife-web >/dev/null 2>&1 || true
  pm2_cmd save --force >/dev/null 2>&1 || true
  systemctl disable pm2-ceplife.service >/dev/null 2>&1 || true
  if port_answers 3000; then
    systemctl stop pm2-ceplife.service >/dev/null 2>&1 || true
    sleep 2
    port_answers 3000 && log "UYARI: :3000 hâlâ cevap veriyor; PM2'yi elle durdurun"
  fi
  return 0
}

state_get() { cat "${STATE_DIR}/$1" 2>/dev/null || true; }
state_set() { printf '%s\n' "$2" >"${STATE_DIR}/$1"; }
