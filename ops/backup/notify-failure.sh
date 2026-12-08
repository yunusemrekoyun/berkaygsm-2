#!/usr/bin/env bash
# Mails the last backup log when the backup service fails (systemd OnFailure).
# Uses the site's own Gmail account from the env file; needs only curl.
#
# Recipient: BACKUP_ALERT_EMAIL, else ALERT_EMAIL (never the shop inbox).
set -Euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
source "${script_dir}/lib.sh"

unit="${1:-ceplife-backup.service}"
from="$(env_value MAIL_FROM_ADDRESS)"
pass="$(env_value MAIL_APP_PASSWORD)"
# Google shows app passwords in space-separated groups; netrc splits on spaces.
pass="${pass//[[:space:]]/}"
to="$(env_value BACKUP_ALERT_EMAIL)"
to="${to:-$(env_value ALERT_EMAIL)}"

if [[ -z "$from" || -z "$pass" || -z "$to" ]]; then
  log "notify-failure: mail settings missing; cannot alert" >&2
  exit 1
fi

body="$(mktemp)"
netrc="$(mktemp)"
trap 'rm -f "$body" "$netrc"' EXIT
chmod 600 "$netrc"
printf 'machine smtp.gmail.com login %s password %s\n' "$from" "$pass" >"$netrc"

{
  printf 'From: CepLife Sunucu <%s>\r\n' "$from"
  printf 'To: %s\r\n' "$to"
  printf 'Subject: =?UTF-8?B?%s?=\r\n' "$(printf 'UYARI: CepLife yedeği alınamadı' | base64 | tr -d '\n')"
  printf 'Content-Type: text/plain; charset=UTF-8\r\n\r\n'
  printf 'Sunucu: %s\nZaman: %s\nServis: %s\n\nSon log satırları:\n\n' \
    "$(hostname)" "$(date '+%Y-%m-%d %H:%M:%S %Z')" "$unit"
  journalctl -u "$unit" -n 40 --no-pager -o short-iso 2>/dev/null || true
} >"$body"

recipients=()
IFS=',' read -ra list <<<"$to"
for r in "${list[@]}"; do
  r="$(printf '%s' "$r" | tr -d '[:space:]')"
  [[ -n "$r" ]] && recipients+=(--mail-rcpt "$r")
done

curl --silent --show-error --ssl-reqd --max-time 60 \
  --url 'smtps://smtp.gmail.com:465' --netrc-file "$netrc" \
  --mail-from "$from" "${recipients[@]}" --upload-file "$body"
