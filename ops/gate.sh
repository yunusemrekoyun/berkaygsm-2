#!/usr/bin/env bash
# Release gate: every step runs and reports; any failure blocks the deploy.
#   npm run gate
# On success with a clean working tree the commit is recorded locally
# (git config ceplife.gate-passed) and ops/deploy/update.sh checks it.
set -uo pipefail

cd "$(git rev-parse --show-toplevel)"
log_file="${TMPDIR:-/tmp}/ceplife-gate.log"
: >"$log_file"
failed=0

step() {
  local label="$1"; shift
  printf '%-10s ' "$label"
  if "$@" >>"$log_file" 2>&1; then
    echo "ok"
  else
    echo "HATA"
    tail -n 25 "$log_file" | sed 's/^/    /'
    failed=1
  fi
}

step "lint" npx eslint . --cache
step "test" npx vitest run
step "build" npx next build

if (( failed )); then
  echo "Kapı kapalı: yukarıdaki hataları düzelt. Tam log: $log_file"
  exit 1
fi

if [[ -z "$(git status --porcelain)" ]]; then
  git config ceplife.gate-passed "$(git rev-parse HEAD)"
  echo "Kapı açık: $(git log -1 --format='%h %s')"
else
  echo "Kapı açık, ama çalışma alanında commit'lenmemiş değişiklik var; deploy için commit'leyip tekrar çalıştır."
fi
