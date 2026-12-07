#!/usr/bin/env bash
# Puts the previous release back in front of nginx. Started by
# `npm run deploy -- --rollback`. The previous slot's container is normally
# still on disk (stopped), so this takes seconds; if it is gone it is
# recreated from the previous image. Running it again goes forward again.
set -Eeuo pipefail
trap 'log "ROLLBACK BAŞARISIZ (satır ${LINENO})"' ERR

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
source "${script_dir}/lib.sh"

require_root
install -d -m 700 "$DEPLOY_DIR" "$STATE_DIR"
assert_vhosts_use_upstream
active="$(active_slot)"
prev="$(state_get previous-slot)"
[[ -n "$prev" && "$prev" != "$active" ]] || die "dönülecek önceki sürüm kayıtlı değil"
log "aktif: ${active} -> geri dönülen: ${prev}"

switched=0
undo_start() {
  # On failure, stop what we started unless nginx already points at it.
  (( switched == 1 )) && return 0
  [[ "$(active_slot 2>/dev/null)" == "$prev" ]] && return 0
  if [[ "$prev" == "pm2" ]]; then pm2_down; else retire_slot "$prev"; fi
}
trap undo_start EXIT

if [[ "$prev" == "pm2" ]]; then
  pm2_up
else
  if ! docker start "$(container_name "$prev")" >/dev/null 2>&1; then
    prev_image="$(state_get previous-image)"
    docker image inspect "$prev_image" >/dev/null 2>&1 \
      || die "önceki container da imajı (${prev_image:-yok}) da bulunamadı"
    log "önceki container yok; ${prev_image} imajından yeniden oluşturuluyor"
    render_env_files
    check_app_dirs
    run_slot "$prev" "$prev_image"
  fi
fi

wait_healthy "$(slot_port "$prev")" 45 || die "önceki sürüm sağlıklı ayağa kalkmadı; trafik değişmedi"
switch_upstream "$prev"
sleep 2
if ! public_check; then
  switch_upstream "$active"
  die "public kontrol başarısız; site ${active} slotunda kaldı"
fi
switched=1
[[ "$prev" == "pm2" ]] || promote_slot "$prev"

# Swap current/previous so running rollback again goes forward.
cur_image="$(state_get current-image)"; prev_image="$(state_get previous-image)"
cur_sha="$(state_get current-sha)"; prev_sha="$(state_get previous-sha)"
state_set current-slot "$prev";      state_set previous-slot "$active"
state_set current-image "$prev_image"; state_set previous-image "$cur_image"
state_set current-sha "$prev_sha";   state_set previous-sha "$cur_sha"
state_set deployed-at "$(date -Is)"

sleep 5
if [[ "$active" == "pm2" ]]; then pm2_down; else retire_slot "$active"; fi
log "TAMAM: site ${prev} slotunda"
