#!/usr/bin/env bash
# Shared helpers for the CepLife host monitor. Sourced, never run directly.
#
# Settings come from the application's env file (/srv/ceplife/shared/.env).
# It is read line by line, never sourced, so values with shell characters
# cannot execute anything.

CEPLIFE_ENV_FILE="${CEPLIFE_ENV_FILE:-/srv/ceplife/shared/.env}"
MONITOR_STATE_DIR="${MONITOR_STATE_DIR:-/var/lib/ceplife-monitor}"
PUBLIC_HOST="${PUBLIC_HOST:-www.ceplife.com}"

# Last value the env file gives KEY, without surrounding quotes.
env_value() {
  local key="$1"
  [[ -r "$CEPLIFE_ENV_FILE" ]] || return 0
  sed -n "s/^${key}=//p" "$CEPLIFE_ENV_FILE" | tail -n 1 |
    sed -E "s/^\"(.*)\"\$/\\1/; s/^'(.*)'\$/\\1/"
}

# Integer setting from the env file, or the default when unset/invalid.
env_int() {
  local value
  value="$(env_value "$1")"
  [[ "$value" =~ ^[0-9]+$ ]] && printf '%s' "$value" || printf '%s' "$2"
}

log() {
  printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*"
}

# send_mail SUBJECT BODY
# Sends a plain-text mail to ALERT_EMAIL (comma separated list allowed) through
# the site's Gmail account with curl. Returns non-zero when it could not send;
# callers log that and try again on the next run.
send_mail() {
  local subject="$1" body="$2" from pass to file netrc rc
  from="$(env_value MAIL_FROM_ADDRESS)"
  pass="$(env_value MAIL_APP_PASSWORD)"
  # Google shows app passwords in space-separated groups; netrc splits on spaces.
  pass="${pass//[[:space:]]/}"
  to="$(env_value ALERT_EMAIL)"
  if [[ -z "$from" || -z "$pass" || -z "$to" ]]; then
    log "mail: ALERT_EMAIL / MAIL_FROM_ADDRESS / MAIL_APP_PASSWORD missing; cannot send: ${subject}" >&2
    return 1
  fi

  file="$(mktemp)"
  netrc="$(mktemp)"
  chmod 600 "$netrc"
  printf 'machine smtp.gmail.com login %s password %s\n' "$from" "$pass" >"$netrc"
  {
    printf 'From: CepLife Sunucu <%s>\r\n' "$from"
    printf 'To: %s\r\n' "$to"
    printf 'Subject: =?UTF-8?B?%s?=\r\n' "$(printf '%s' "$subject" | base64 | tr -d '\n')"
    printf 'Date: %s\r\n' "$(LC_ALL=C date -R)"
    printf 'MIME-Version: 1.0\r\n'
    printf 'Content-Type: text/plain; charset=UTF-8\r\n'
    printf 'Content-Transfer-Encoding: 8bit\r\n\r\n'
    printf '%s\n\nSunucu: %s\nZaman: %s\n' "$body" "$(hostname)" "$(date '+%Y-%m-%d %H:%M:%S %Z')"
  } >"$file"

  local recipients=() list r
  IFS=',' read -ra list <<<"$to"
  for r in "${list[@]}"; do
    r="$(printf '%s' "$r" | tr -d '[:space:]')"
    [[ -n "$r" ]] && recipients+=(--mail-rcpt "$r")
  done

  curl --silent --show-error --ssl-reqd --max-time 60 \
    --url 'smtps://smtp.gmail.com:465' --netrc-file "$netrc" \
    --mail-from "$from" "${recipients[@]}" --upload-file "$file"
  rc=$?
  rm -f "$file" "$netrc"
  if [[ $rc -ne 0 ]]; then
    log "mail: send failed (curl exit ${rc}): ${subject}" >&2
  fi
  return $rc
}
