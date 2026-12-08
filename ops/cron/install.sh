#!/usr/bin/env bash
# Installs (or updates) the CepLife host cron jobs on the VPS. Run as root from
# a checkout of the repo:  bash ops/cron/install.sh
#
# - copies the scripts to /opt/ceplife-ops/cron (root-owned)
# - installs and enables ceplife-mng-sync.timer (every 30 minutes)
# - repeated failures are mailed (once a day) via notify-failure.sh, using the
#   MAIL_* settings already in the env file; the recipient is ALERT_EMAIL
#   (CRON_ALERT_EMAIL or BACKUP_ALERT_EMAIL override it)
#
# Needs CRON_SECRET in /srv/ceplife/shared/.env (the same value the app reads;
# generate once with: openssl rand -hex 32) and a deploy after adding it.
set -Eeuo pipefail

[[ "${EUID}" -eq 0 ]] || { echo "run as root" >&2; exit 1; }
src_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
dest="/opt/ceplife-ops/cron"

install -d -m 755 /opt/ceplife-ops
install -d -m 755 "$dest"
for script in ceplife-mng-sync.sh notify-failure.sh; do
  install -m 750 -o root -g root "${src_dir}/${script}" "${dest}/${script}"
done
install -d -m 700 /var/lib/ceplife-ops

for unit in ceplife-mng-sync.service ceplife-mng-sync.timer; do
  install -m 644 "${src_dir}/systemd/${unit}" "/etc/systemd/system/${unit}"
done
systemctl daemon-reload
systemctl enable --now ceplife-mng-sync.timer

if ! grep -Eq '^(export[[:space:]]+)?(CRON_SECRET|MNG_CRON_SECRET)=.+' /srv/ceplife/shared/.env 2>/dev/null; then
  echo "WARNING: CRON_SECRET is not set in /srv/ceplife/shared/.env; the sync will fail until it is." >&2
fi

echo "installed. next run:"
systemctl list-timers ceplife-mng-sync.timer --no-pager | sed -n '1,2p'
echo "manual run:  systemctl start ceplife-mng-sync.service && journalctl -u ceplife-mng-sync -n 5"
