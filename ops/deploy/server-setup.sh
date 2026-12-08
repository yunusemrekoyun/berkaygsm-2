#!/usr/bin/env bash
# One-time (idempotent) preparation of the VPS for Docker deploys. Changes
# nothing about which process serves the site: nginx keeps sending requests to
# the PM2 process on :3000 until the first deploy switches it.
#
#   bash ops/deploy/server-setup.sh        (as root, from any copy of the repo)
#
# - Docker Engine from Docker's apt repo, plus a resource-limited build
#   environment (1 CPU, 3 GB) so a build cannot starve the live site
# - 2 GB swap file (the server has none)
# - git checkout of the public repo at /srv/ceplife/app (branch main)
# - /etc/nginx/conf.d/ceplife-upstream.conf -> 127.0.0.1:3000 (current PM2)
# - ceplife.com / staging vhosts: proxy_pass -> the ceplife_app upstream
# - media vhost: /private/ (invoice PDFs) no longer served publicly
# - /srv/ceplife/shared/.env no longer world-readable (root:ceplife 640)
# nginx changes are checked with nginx -t, nginx -T and a live request; on any
# failure the full /etc/nginx backup is restored.
set -Eeuo pipefail
trap 'echo "SETUP BAŞARISIZ (satır ${LINENO})" >&2' ERR

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
source "${script_dir}/lib.sh"
require_root

REPO_URL="https://github.com/yunusemrekoyun/berkaygsm-2.git"
SITES=(/etc/nginx/sites-available/ceplife.com.conf /etc/nginx/sites-available/staging.ceplife.com.conf)
MEDIA_SITE=/etc/nginx/sites-available/media.ceplife.com.conf

# --- Docker ------------------------------------------------------------------
if ! command -v docker >/dev/null; then
  log "Docker kuruluyor"
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  codename="$(. /etc/os-release && echo "${UBUNTU_CODENAME:-$VERSION_CODENAME}")"
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu ${codename} stable" \
    >/etc/apt/sources.list.d/docker.list
  apt-get update -qq
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq \
    docker-ce docker-ce-cli containerd.io docker-buildx-plugin
fi
if [[ ! -f /etc/docker/daemon.json ]]; then
  install -d -m 755 /etc/docker
  cat >/etc/docker/daemon.json <<'EOF'
{
  "log-driver": "json-file",
  "log-opts": { "max-size": "10m", "max-file": "5" },
  "live-restore": true
}
EOF
  systemctl restart docker 2>/dev/null || true
fi
systemctl enable --now docker >/dev/null
log "Docker: $(docker --version)"

if ! docker buildx inspect "$BUILDER" >/dev/null 2>&1; then
  log "build ortamı oluşturuluyor (${BUILDER}: 1 çekirdek, 3 GB)"
  docker buildx create --name "$BUILDER" --driver docker-container \
    --driver-opt cpu-quota=100000 --driver-opt cpu-period=100000 \
    --driver-opt memory=3g --driver-opt memory-swap=5g >/dev/null
fi
docker buildx inspect --bootstrap "$BUILDER" >/dev/null

# --- swap --------------------------------------------------------------------
if ! swapon --show=NAME --noheadings | grep -q .; then
  log "2 GB swap dosyası oluşturuluyor"
  fallocate -l 2G /swapfile
  chmod 600 /swapfile
  mkswap /swapfile >/dev/null
  swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >>/etc/fstab
  sysctl -q vm.swappiness=10
  echo 'vm.swappiness=10' >/etc/sysctl.d/90-ceplife-swap.conf
fi

# --- source checkout, dirs, env permissions ----------------------------------
if [[ ! -d "${APP_DIR}/.git" ]]; then
  log "repo klonlanıyor: ${APP_DIR}"
  git clone --branch main "$REPO_URL" "$APP_DIR"
fi
git config --global --get-all safe.directory | grep -qxF "$APP_DIR" \
  || git config --global --add safe.directory "$APP_DIR"
install -d -m 700 "$DEPLOY_DIR" "$STATE_DIR" "$LOG_DIR"
check_app_dirs
chown root:"$APP_GID" "$ENV_FILE"
chmod 640 "$ENV_FILE"
# .env copies hold the same secrets; keep them root-only.
find "$(dirname "$ENV_FILE")" -maxdepth 1 -name '.env.bak*' -type f -exec chmod 600 {} +

# --- nginx -------------------------------------------------------------------
nginx_backup="/root/nginx-yedek-$(date +%Y%m%d-%H%M%S)"
cp -a /etc/nginx "$nginx_backup"
log "nginx yedeği: ${nginx_backup}"

restore_nginx() {
  log "nginx yedeği geri yükleniyor: $1"
  rm -rf /etc/nginx && cp -a "$nginx_backup" /etc/nginx
  nginx -t -q && systemctl reload nginx
  die "nginx değişikliği geri alındı ($1)"
}

if [[ ! -f "$UPSTREAM_FILE" ]]; then
  cat >"$UPSTREAM_FILE" <<'EOF'
# Managed by ops/deploy. Active slot: pm2
upstream ceplife_app {
    server 127.0.0.1:3000;
}
EOF
  chmod 644 "$UPSTREAM_FILE"
fi

for site in "${SITES[@]}"; do
  [[ -f "$site" ]] || { log "UYARI: ${site} yok, atlandı"; continue; }
  sed -i -E 's#proxy_pass[[:space:]]+http://(127\.0\.0\.1|localhost):3000/?[[:space:]]*;#proxy_pass http://ceplife_app;#' "$site"
done

if [[ -f "$MEDIA_SITE" ]]; then
  if ! grep -q 'location \^~ /private/' "$MEDIA_SITE"; then
    # Before the "location / {" of every server block that serves media.
    perl -0pi -e 's#(\n([ \t]*)location / \{)#\n$2location ^~ /private/ { return 404; }\n$1#g' "$MEDIA_SITE"
  fi
  grep -q 'location \^~ /private/' "$MEDIA_SITE" || restore_nginx "media /private/ kuralı eklenemedi"
else
  log "UYARI: ${MEDIA_SITE} yok; /private/ kapatılamadı"
fi

nginx -t -q 2>/dev/null || restore_nginx "nginx -t başarısız"
systemctl reload nginx || restore_nginx "reload başarısız"
( assert_vhosts_use_upstream ) || restore_nginx "vhost'lar upstream'e geçmedi"

code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 20 \
  --resolve "${PUBLIC_HOST}:443:127.0.0.1" "https://${PUBLIC_HOST}/api/health" || true)"
[[ "$code" == "200" ]] || restore_nginx "site kontrolü ${code}"
log "site kontrolü: ${code} (trafik hâlâ PM2 :3000 üzerinde)"

sample="$(find "${MEDIA_DIR}/private" -type f -print -quit 2>/dev/null || true)"
if [[ -n "$sample" ]]; then
  # nginx reload is asynchronous: old workers can answer for a moment.
  for _ in 1 2 3 4 5; do
    pcode="$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 \
      --resolve media.ceplife.com:443:127.0.0.1 "https://media.ceplife.com/${sample#"${MEDIA_DIR}"/}" || true)"
    [[ "$pcode" == "404" ]] && break
    sleep 1
  done
  [[ "$pcode" == "404" ]] || die "media /private/ hâlâ erişilebilir (HTTP ${pcode}); ${MEDIA_SITE} elle düzenlenmeli"
  log "media /private/ kapalı (${pcode})"
fi
log "kurulum tamam"
