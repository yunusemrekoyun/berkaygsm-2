#!/usr/bin/env bash
# Installs (or updates) the CepLife backup job on the VPS. Run as root from a
# checkout of the repo:  bash ops/backup/install.sh
#
# - installs mongodump/mongorestore/mongosh (MongoDB apt repo) and rclone
# - copies the scripts to /opt/ceplife-ops/backup (root-owned: the app user
#   cannot change what root runs)
# - installs and enables the systemd timer (daily 04:00 Europe/Istanbul)
#
# Google Drive is connected separately, once:  rclone config  (remote name used
# in BACKUP_RCLONE_REMOTE in /srv/ceplife/shared/.env).
set -Eeuo pipefail

[[ "${EUID}" -eq 0 ]] || { echo "run as root" >&2; exit 1; }
src_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
dest="/opt/ceplife-ops/backup"

if ! command -v mongodump >/dev/null || ! command -v mongosh >/dev/null; then
  install -d -m 755 /usr/share/keyrings
  curl -fsSL https://pgp.mongodb.com/server-8.0.asc |
    gpg --dearmor --yes -o /usr/share/keyrings/mongodb-server-8.0.gpg
  codename="$(. /etc/os-release && echo "${UBUNTU_CODENAME:-noble}")"
  echo "deb [ arch=amd64,arm64 signed-by=/usr/share/keyrings/mongodb-server-8.0.gpg ] https://repo.mongodb.org/apt/ubuntu ${codename}/mongodb-org/8.0 multiverse" \
    >/etc/apt/sources.list.d/mongodb-org-8.0.list
  apt-get update -qq
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq mongodb-database-tools mongodb-mongosh
fi

if ! command -v rclone >/dev/null; then
  curl -fsSL https://rclone.org/install.sh | bash
fi

install -d -m 755 /opt/ceplife-ops
install -d -m 755 "$dest"
for f in lib.sh ceplife-backup.sh ceplife-restore.sh notify-failure.sh; do
  install -m 750 -o root -g root "${src_dir}/${f}" "${dest}/${f}"
done
install -d -m 700 /srv/backups /srv/backups/ceplife

for unit in ceplife-backup.service ceplife-backup.timer ceplife-backup-failure@.service; do
  install -m 644 "${src_dir}/systemd/${unit}" "/etc/systemd/system/${unit}"
done
systemctl daemon-reload
systemctl enable --now ceplife-backup.timer

echo "installed. next run:"
systemctl list-timers ceplife-backup.timer --no-pager | sed -n '1,2p'
