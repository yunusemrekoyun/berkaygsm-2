#!/usr/bin/env bash
# Mails the last log lines of a failed monitor unit (systemd OnFailure).
set -Euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
source "${script_dir}/lib.sh"

unit="${1:-ceplife-monthly-report.service}"
send_mail "UYARI: CepLife – zamanlanmış görev başarısız (${unit})" \
  "Zamanlanmış görev başarısız oldu: ${unit}

Son log satırları:

$(journalctl -u "$unit" -n 40 --no-pager -o short-iso 2>/dev/null || true)"
