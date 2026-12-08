#!/usr/bin/env bash
# Mails the owner that a CepLife host cron job keeps failing, with its last
# log lines. Uses the site's own Gmail account from the env file; needs only
# curl.
#
# Usage: notify-failure.sh <systemd unit> [reason]
# Recipient: CRON_ALERT_EMAIL, else BACKUP_ALERT_EMAIL, else ALERT_EMAIL
# (never the shop inbox).
set -Euo pipefail

CEPLIFE_ENV_FILE="${CEPLIFE_ENV_FILE:-/srv/ceplife/shared/.env}"

env_value() {
  local key="$1"
  [[ -r "$CEPLIFE_ENV_FILE" ]] || return 0
  sed -n -E "s/^(export[[:space:]]+)?${key}=//p" "$CEPLIFE_ENV_FILE" | tail -n 1 |
    tr -d '\r' | sed -E "s/^\"(.*)\"\$/\\1/; s/^'(.*)'\$/\\1/"
}

unit="${1:-ceplife-mng-sync.service}"
reason="${2:-}"
from="$(env_value MAIL_FROM_ADDRESS)"
pass="$(env_value MAIL_APP_PASSWORD)"
# Google shows app passwords in space-separated groups; netrc splits on spaces.
pass="${pass//[[:space:]]/}"
to="$(env_value CRON_ALERT_EMAIL)"
to="${to:-$(env_value BACKUP_ALERT_EMAIL)}"
to="${to:-$(env_value ALERT_EMAIL)}"

if [[ -z "$from" || -z "$pass" || -z "$to" ]]; then
  echo "notify-failure: mail settings missing; cannot alert" >&2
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
  printf 'Subject: =?UTF-8?B?%s?=\r\n' \
    "$(printf 'UYARI: CepLife zamanlanmış görev çalışmıyor (%s)' "$unit" | base64 | tr -d '\n')"
  printf 'Content-Type: text/plain; charset=UTF-8\r\n\r\n'
  printf 'Sunucu: %s\nZaman: %s\nServis: %s\n' \
    "$(hostname)" "$(date '+%Y-%m-%d %H:%M:%S %Z')" "$unit"
  [[ -n "$reason" ]] && printf 'Durum: %s\n' "$reason"
  printf '\nBu uyarı, görev düzelene kadar günde en fazla bir kez gönderilir.\n\nSon log satırları:\n\n'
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
