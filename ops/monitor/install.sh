#!/usr/bin/env bash
# Installs (or updates) the CepLife host monitor and the monthly report timer
# on the VPS. Run as root from a checkout of the repo:
#   bash ops/monitor/install.sh
#
# - copies the scripts to /opt/ceplife-ops/monitor (root-owned: the app user
#   cannot change what root runs)
# - installs and enables ceplife-monitor.timer (every 5 minutes) and
#   ceplife-monthly-report.timer (1st of the month, 09:00 Europe/Istanbul)
#
# Needs ALERT_EMAIL, MAIL_FROM_ADDRESS, MAIL_APP_PASSWORD and CRON_SECRET (or
# MNG_CRON_SECRET) in /srv/ceplife/shared/.env. Test with:
#   /opt/ceplife-ops/monitor/ceplife-monitor.sh
set -Eeuo pipefail

[[ "${EUID}" -eq 0 ]] || { echo "run as root" >&2; exit 1; }
src_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
dest="/opt/ceplife-ops/monitor"

for cmd in curl openssl flock; do
  command -v "$cmd" >/dev/null || { echo "missing command: $cmd" >&2; exit 1; }
done

install -d -m 755 /opt/ceplife-ops
install -d -m 755 "$dest"
for f in lib.sh ceplife-monitor.sh ceplife-monthly-report.sh notify-failure.sh; do
  install -m 750 -o root -g root "${src_dir}/${f}" "${dest}/${f}"
done
install -d -m 700 /var/lib/ceplife-monitor

for unit in ceplife-monitor.service ceplife-monitor.timer \
  ceplife-monthly-report.service ceplife-monthly-report.timer \
  ceplife-monitor-failure@.service; do
  install -m 644 "${src_dir}/systemd/${unit}" "/etc/systemd/system/${unit}"
done
systemctl daemon-reload
systemctl enable --now ceplife-monitor.timer ceplife-monthly-report.timer
# First run now; the 5-minute timer counts from the last run.
systemctl start --no-block ceplife-monitor.service

env_file="/srv/ceplife/shared/.env"
for key in ALERT_EMAIL MAIL_FROM_ADDRESS MAIL_APP_PASSWORD; do
  grep -q "^${key}=." "$env_file" 2>/dev/null || echo "WARNING: ${key} is not set in ${env_file}" >&2
done
grep -Eq '^(CRON_SECRET|MNG_CRON_SECRET)=.' "$env_file" 2>/dev/null ||
  echo "WARNING: CRON_SECRET is not set in ${env_file}; the monthly report cannot run" >&2

echo "installed. timers:"
systemctl list-timers ceplife-monitor.timer ceplife-monthly-report.timer --no-pager | sed -n '1,3p'
