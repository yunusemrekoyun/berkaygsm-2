#!/usr/bin/env bash
# CepLife host monitor. Run as root every 5 minutes by ceplife-monitor.timer.
#
# Checks: site health, app container, disk, memory, last backup, TLS
# certificate, and "Mail send failed" lines in the app logs. One mail per
# problem to ALERT_EMAIL; repeated every 6 hours while it lasts, and a
# "düzeldi" mail when it is over. State lives in /var/lib/ceplife-monitor.
#
# Thresholds (optional, in /srv/ceplife/shared/.env):
#   MONITOR_DISK_PERCENT=85  MONITOR_MIN_AVAILABLE_MB=300
#   MONITOR_BACKUP_MAX_AGE_HOURS=30  MONITOR_TLS_MIN_DAYS=14
set -Euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
source "${script_dir}/lib.sh"

[[ "${EUID}" -eq 0 ]] || { echo "run as root" >&2; exit 1; }

DEPLOY_STATE_DIR="/srv/ceplife/deploy/state"
BOOT_ID_FILE="/proc/sys/kernel/random/boot_id"
BACKUP_LAST_SUCCESS="/srv/backups/ceplife/state/last-success"
BACKUP_INSTALLED_MARK="/opt/ceplife-ops/backup/ceplife-backup.sh"
REPEAT_SECONDS=$((6 * 3600))

DISK_PERCENT="$(env_int MONITOR_DISK_PERCENT 85)"
MIN_AVAILABLE_MB="$(env_int MONITOR_MIN_AVAILABLE_MB 300)"
BACKUP_MAX_AGE_HOURS="$(env_int MONITOR_BACKUP_MAX_AGE_HOURS 30)"
TLS_MIN_DAYS="$(env_int MONITOR_TLS_MIN_DAYS 14)"

install -d -m 700 "$MONITOR_STATE_DIR"
exec 9>"${MONITOR_STATE_DIR}/lock"
flock -n 9 || { log "another monitor run is active; skipping"; exit 0; }

now="$(date +%s)"

# problem KEY TITLE DETAIL
# Mails "SORUN: TITLE" the first time and every 6 hours while it persists.
problem() {
  local key="$1" title="$2" detail="$3" file="${MONITOR_STATE_DIR}/${1}.alert" last=0
  [[ -f "$file" ]] && last="$(head -n1 "$file" 2>/dev/null || echo 0)"
  [[ "$last" =~ ^[0-9]+$ ]] || last=0
  log "PROBLEM ${key}: ${detail}"
  if (( last == 0 )); then
    send_mail "SORUN: CepLife – ${title}" "${title}

${detail}" && printf '%s\n%s\n' "$now" "$title" >"$file"
  elif (( now - last >= REPEAT_SECONDS )); then
    send_mail "SORUN DEVAM EDİYOR: CepLife – ${title}" "Sorun hâlâ devam ediyor: ${title}

${detail}" && printf '%s\n%s\n' "$now" "$title" >"$file"
  fi
  return 0
}

# ok KEY DETAIL — mails "DÜZELDİ" once if KEY was in alert.
ok() {
  local key="$1" detail="${2:-}" file="${MONITOR_STATE_DIR}/${1}.alert" title
  [[ -f "$file" ]] || return 0
  title="$(sed -n '2p' "$file")"
  log "RECOVERED ${key}"
  send_mail "DÜZELDİ: CepLife – ${title:-$key}" "Sorun giderildi: ${title:-$key}
${detail}" && rm -f "$file"
  return 0
}

# event KEY MIN_INTERVAL_SECONDS TITLE DETAIL — one-off notice, rate limited.
event() {
  local key="$1" interval="$2" title="$3" detail="$4" file="${MONITOR_STATE_DIR}/${1}.event" last=0
  [[ -f "$file" ]] && last="$(cat "$file" 2>/dev/null || echo 0)"
  [[ "$last" =~ ^[0-9]+$ ]] || last=0
  log "EVENT ${key}: ${detail}"
  if (( now - last >= interval )); then
    send_mail "UYARI: CepLife – ${title}" "${title}

${detail}" && printf '%s\n' "$now" >"$file"
  fi
  return 0
}

# ─── site health ─────────────────────────────────────────────────────────────
check_health() {
  local body fails_file="${MONITOR_STATE_DIR}/health.fails" fails=0
  body="$(curl -s --max-time 15 --resolve "${PUBLIC_HOST}:443:127.0.0.1" \
    "https://${PUBLIC_HOST}/api/health" 2>&1 || true)"
  if [[ "$body" == *'"ok":true'* ]]; then
    rm -f "$fails_file"
    ok health "Site yeniden cevap veriyor."
    return
  fi
  [[ -f "$fails_file" ]] && fails="$(cat "$fails_file" 2>/dev/null || echo 0)"
  [[ "$fails" =~ ^[0-9]+$ ]] || fails=0
  fails=$((fails + 1))
  printf '%s\n' "$fails" >"$fails_file"
  if (( fails >= 2 )); then
    problem health "Site sağlık kontrolü başarısız" \
      "https://${PUBLIC_HOST}/api/health art arda ${fails} kontrolde cevap vermedi veya veritabanı kapalı.
Yanıt: ${body:0:300}"
  fi
}

# ─── app container ───────────────────────────────────────────────────────────
check_container() {
  local slot name info id running restarts started base="${MONITOR_STATE_DIR}/container.last"
  slot="$(cat "${DEPLOY_STATE_DIR}/current-slot" 2>/dev/null || true)"
  case "$slot" in
    blue|green) ;;
    *) return ;; # not on Docker yet (pm2) or never deployed
  esac
  command -v docker >/dev/null || return
  name="ceplife-${slot}"
  info="$(docker inspect -f '{{.Id}} {{.State.Running}} {{.RestartCount}} {{.State.StartedAt}}' "$name" 2>/dev/null || true)"
  if [[ -z "$info" ]]; then
    problem container "Uygulama konteyneri bulunamadı" "Aktif slot ${slot}, fakat ${name} konteyneri yok."
    return
  fi
  read -r id running restarts started <<<"$info"
  if [[ "$running" != "true" ]]; then
    problem container "Uygulama konteyneri çalışmıyor" "${name} durmuş durumda (docker ps -a ile bakın)."
    return
  fi
  ok container "${name} çalışıyor."

  local prev_id="" prev_restarts="" prev_started="" prev_boot="" boot
  boot="$(cat "$BOOT_ID_FILE" 2>/dev/null || true)"
  [[ -f "$base" ]] && read -r prev_id prev_restarts prev_started prev_boot <"$base"
  printf '%s %s %s %s\n' "$id" "$restarts" "$started" "$boot" >"$base"
  # Different container id = a deploy or rollback, not a crash.
  # Different boot id = the host rebooted (planned or by the provider).
  if [[ -n "$prev_id" && "$prev_id" == "$id" && -n "$prev_boot" && "$prev_boot" != "$boot" ]]; then
    log "host rebooted; container restart ignored"
  elif [[ -n "$prev_id" && "$prev_id" == "$id" ]] &&
    [[ "$prev_restarts" != "$restarts" || "$prev_started" != "$started" ]]; then
    event container-restart 3600 "Uygulama yeniden başladı" \
      "${name} son kontrolden bu yana yeniden başladı (yeniden başlama sayısı: ${restarts}, başlama: ${started}).
Son loglar: docker logs --tail 200 ${name}"
  fi
}

# ─── disk and memory ─────────────────────────────────────────────────────────
check_disk() {
  local used
  used="$(df -P / | awk 'NR==2 { gsub("%", "", $5); print $5 }')"
  [[ "$used" =~ ^[0-9]+$ ]] || return
  if (( used > DISK_PERCENT )); then
    problem disk "Disk dolmak üzere" "Kök dizin %${used} dolu (sınır %${DISK_PERCENT}).
Bakılacak yerler: docker system df, /srv/backups, /srv/ceplife/deploy/logs"
  else
    ok disk "Kök dizin %${used} dolu."
  fi
}

check_memory() {
  local avail_kb avail_mb
  avail_kb="$(awk '/^MemAvailable:/ { print $2 }' /proc/meminfo)"
  [[ "$avail_kb" =~ ^[0-9]+$ ]] || return
  avail_mb=$((avail_kb / 1024))
  if (( avail_mb < MIN_AVAILABLE_MB )); then
    problem memory "Bellek azaldı" "Kullanılabilir bellek ${avail_mb} MB (sınır ${MIN_AVAILABLE_MB} MB).
$(free -m 2>/dev/null || true)"
  else
    ok memory "Kullanılabilir bellek ${avail_mb} MB."
  fi
}

# ─── backup ──────────────────────────────────────────────────────────────────
check_backup() {
  [[ -f "$BACKUP_INSTALLED_MARK" ]] || return # backup job not installed
  local age_h
  if [[ ! -f "$BACKUP_LAST_SUCCESS" ]]; then
    problem backup "Başarılı yedek yok" "${BACKUP_LAST_SUCCESS} bulunamadı: yedek hiç tamamlanmamış.
journalctl -u ceplife-backup.service -n 100"
    return
  fi
  age_h=$(( (now - $(stat -c %Y "$BACKUP_LAST_SUCCESS")) / 3600 ))
  if (( age_h >= BACKUP_MAX_AGE_HOURS )); then
    problem backup "Yedek gecikti" "Son başarılı yedek ${age_h} saat önce (sınır ${BACKUP_MAX_AGE_HOURS} saat).
journalctl -u ceplife-backup.service -n 100"
  else
    ok backup "Son başarılı yedek ${age_h} saat önce."
  fi
}

# ─── TLS certificate ─────────────────────────────────────────────────────────
check_tls() {
  local end end_s days
  end="$(echo | timeout 20 openssl s_client -connect 127.0.0.1:443 -servername "$PUBLIC_HOST" 2>/dev/null |
    openssl x509 -noout -enddate 2>/dev/null | sed 's/^notAfter=//')"
  if [[ -z "$end" ]]; then
    log "tls: certificate could not be read"
    return # the health check reports an unreachable site
  fi
  end_s="$(date -d "$end" +%s 2>/dev/null || echo 0)"
  days=$(( (end_s - now) / 86400 ))
  if (( days < TLS_MIN_DAYS )); then
    problem tls "SSL sertifikası bitiyor" "${PUBLIC_HOST} sertifikasının bitmesine ${days} gün var (${end}).
Kontrol: certbot renew --dry-run ; systemctl status certbot.timer"
  else
    ok tls "Sertifika ${days} gün geçerli."
  fi
}

# ─── mail failures in the app logs ───────────────────────────────────────────
check_mail_failures() {
  local slot name since_file="${MONITOR_STATE_DIR}/mail.since" since count
  slot="$(cat "${DEPLOY_STATE_DIR}/current-slot" 2>/dev/null || true)"
  case "$slot" in blue|green) ;; *) return ;; esac
  command -v docker >/dev/null || return
  name="ceplife-${slot}"
  since="$(cat "$since_file" 2>/dev/null || echo $((now - 600)))"
  [[ "$since" =~ ^[0-9]+$ ]] || since=$((now - 600))
  count="$(docker logs --since "$since" "$name" 2>&1 | grep -c 'Mail send failed' || true)"
  printf '%s\n' "$now" >"$since_file"
  [[ "$count" =~ ^[0-9]+$ ]] || return
  if (( count >= 2 )); then
    # The site's SMTP account may be what is broken; then this mail fails too
    # and the problem is only in the journal (journalctl -u ceplife-monitor).
    problem mail "Site e-posta gönderemiyor" "Son kontrolden bu yana ${count} e-posta gönderilemedi.
Sipariş, şifre sıfırlama ve uyarı e-postaları etkilenebilir.
docker logs --since 1h ${name} 2>&1 | grep 'Mail send failed'"
  elif (( count == 0 )); then
    ok mail "Son kontrolde e-posta hatası yok."
  fi
}

for check in check_health check_container check_disk check_memory check_backup check_tls check_mail_failures; do
  "$check" || log "${check}: unexpected error"
done
