#!/usr/bin/env bash
# Server side of a release. Started by ops/deploy/update.sh from the laptop:
#   bash /srv/ceplife/app/ops/deploy/deploy.sh <full commit sha>
#
# Order: preflight -> build image -> DB dump -> start new slot -> health ->
# switch nginx -> public check -> record state -> stop old slot. Until the
# switch nothing that serves traffic is touched, so a failure before it leaves
# the site exactly as it was.
set -Eeuo pipefail
trap 'log "DEPLOY BAŞARISIZ (satır ${LINENO})"' ERR

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
source "${script_dir}/lib.sh"

require_root
expected_sha="${1:-}"
[[ "$expected_sha" =~ ^[0-9a-f]{40}$ ]] || die "kullanım: deploy.sh <tam commit sha>"

# --- preflight -------------------------------------------------------------
for c in docker git curl nginx python3 setpriv; do command -v "$c" >/dev/null || die "eksik komut: $c"; done
[[ -f "$ENV_FILE" ]] || die "env dosyası yok: $ENV_FILE"
[[ -f "$UPSTREAM_FILE" ]] || die "upstream dosyası yok (önce server-setup.sh)"
[[ -x "$BACKUP_SCRIPT" ]] || die "yedek scripti yok: $BACKUP_SCRIPT"
docker buildx inspect "$BUILDER" >/dev/null 2>&1 || die "build ortamı yok (önce server-setup.sh)"
free_gb="$(df -Pk /var/lib/docker | awk 'NR==2 {print int($4/1048576)}')"
(( free_gb >= 5 )) || die "diskte yer az (${free_gb} GB boş, en az 5 GB gerekli)"
install -d -m 700 "$DEPLOY_DIR" "$STATE_DIR" "$LOG_DIR"
assert_vhosts_use_upstream
check_app_dirs

head_sha="$(git -C "$APP_DIR" rev-parse HEAD)"
[[ "$head_sha" == "$expected_sha" ]] || die "checkout ${head_sha:0:7}, beklenen ${expected_sha:0:7}"
active="$(active_slot)"
if [[ "$active" == "pm2" ]]; then
  pm2_cmd pid ceplife-web >/dev/null 2>&1 || die "pm2 komutu çalışmıyor; trafik değişmedi"
  target="blue"
else
  target="$(other_slot "$active")"
fi

render_env_files
# The tag covers the code and the public build-time values: changing either
# gives a new image, and an old tag is never overwritten.
short="${expected_sha:0:7}"
build_env_sha="$(sha256sum "${DEPLOY_DIR}/build.env" | cut -d' ' -f1)"
build_hash="${build_env_sha:0:8}"
image="${IMAGE_REPO}:${short}-${build_hash}"
log "sürüm ${short} | aktif: ${active} | hedef: ${target} (:$(slot_port "$target"))"

# --- build -----------------------------------------------------------------
if docker image inspect "$image" >/dev/null 2>&1; then
  log "imaj zaten var: ${image}"
else
  log "imaj build ediliyor: ${image} (1 çekirdek / 3 GB ile sınırlı)"
  started=$(date +%s)
  docker buildx build --builder "$BUILDER" --load \
    --secret "id=buildenv,src=${DEPLOY_DIR}/build.env" \
    --build-arg "BUILD_ENV_HASH=${build_env_sha}" \
    --label "ceplife.sha=${expected_sha}" \
    -t "$image" "$APP_DIR"
  log "build bitti ($(( $(date +%s) - started )) sn)"
fi

# --- pre-deploy database dump ----------------------------------------------
log "deploy öncesi veritabanı yedeği"
"$BACKUP_SCRIPT" --local || die "yedek alınamadı; deploy durduruldu"

# --- start the new slot and wait for it ------------------------------------
switched=0
cleanup_target() {
  # On any failure, remove the new slot unless nginx is already pointing at it.
  (( switched == 1 )) && return 0
  if [[ "$(active_slot 2>/dev/null)" != "$target" ]]; then
    docker rm -f "$(container_name "$target")" >/dev/null 2>&1 || true
  fi
}
trap cleanup_target EXIT

port="$(slot_port "$target")"
if [[ "$target" != "$active" ]] && container_exists "$target"; then
  log "not: ${target} slotundaki eski sürüm container'ı yerini yenisine bırakıyor (imajı duruyor)"
fi
run_slot "$target" "$image"
log "yeni container başladı, sağlık kontrolü bekleniyor"
if ! wait_healthy "$port" 60; then
  log "yeni sürüm sağlıklı değil; son loglar:"
  docker logs --tail 40 "$(container_name "$target")" 2>&1 || true
  die "sağlık kontrolü geçmedi; trafik değişmedi, site eski sürümde"
fi
log "yeni sürüm sağlıklı"

# --- switch traffic ----------------------------------------------------------
switch_upstream "$target"
sleep 2
if ! public_check; then
  log "site nginx üzerinden cevap vermiyor; eski slota dönülüyor"
  switch_upstream "$active"
  die "public kontrol başarısız; site eski sürümde"
fi
switched=1
promote_slot "$target"
log "https://${PUBLIC_HOST} yeni sürümden cevap veriyor"

prev_image="$(state_get current-image)"
state_set previous-image "$([[ "$active" == "pm2" ]] && echo pm2 || echo "$prev_image")"
state_set previous-sha "$([[ "$active" == "pm2" ]] && echo pm2 || state_get current-sha)"
state_set previous-slot "$active"
state_set current-image "$image"
state_set current-sha "$expected_sha"
state_set current-slot "$target"
state_set deployed-at "$(date -Is)"

# --- retire the old slot (kept on disk for rollback) -------------------------
sleep 5   # let in-flight requests on the old slot finish
if [[ "$active" == "pm2" ]]; then
  log "PM2 süreci durduruluyor (dosyaları yerinde kalıyor)"
  pm2_down
else
  retire_slot "$active"
fi

# --- housekeeping: keep current, previous and one more image ---------------
keep="$(printf '%s\n%s\n' "$image" "$(state_get previous-image)")"
docker image ls "$IMAGE_REPO" --format '{{.CreatedAt}}|{{.Repository}}:{{.Tag}}' |
  sort -r | awk -F'|' 'NR>3 {print $2}' | while read -r old; do
    grep -qxF "$old" <<<"$keep" || docker image rm "$old" >/dev/null 2>&1 || true
  done
docker buildx prune --builder "$BUILDER" -f --keep-storage 5GB >/dev/null 2>&1 || true

log "TAMAM: ${short} canlıda (${target}). Geri almak için: npm run deploy -- --rollback"
