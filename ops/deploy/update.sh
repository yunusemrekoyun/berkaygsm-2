#!/usr/bin/env bash
# Release CepLife from this machine.
#
#   bash ops/deploy/update.sh              deploy origin/main
#   bash ops/deploy/update.sh --rollback   put the previous release back
#   bash ops/deploy/update.sh --status     what is live
#
# Before a deploy: `npm run gate` must pass and main must be pushed. The server
# pulls the same commit from GitHub, builds the image and runs deploy.sh in the
# background, so a dropped SSH connection does not stop it; this script just
# follows the log. One SSH connection (one password prompt) per run.
#
# Target: CEPLIFE_SSH (default root@72.60.181.136).
set -Eeuo pipefail

target="${CEPLIFE_SSH:-root@72.60.181.136}"
mode="deploy"
case "${1:-}" in
  "") ;;
  --rollback) mode="rollback" ;;
  --status) mode="status" ;;
  *) echo "kullanım: $0 [--rollback|--status]" >&2; exit 2 ;;
esac

repo="$(git rev-parse --show-toplevel)"
cd "$repo"

ssh_opts=(-o ServerAliveInterval=30 -o ServerAliveCountMax=4)
remote() { ssh "${ssh_opts[@]}" "$target" "$@"; }

if [[ "$mode" == "status" ]]; then
  remote 'cd /srv/ceplife/deploy/state 2>/dev/null || { echo "henüz deploy yok"; exit 0; }
    for f in current-sha current-slot current-image previous-sha previous-slot previous-image deployed-at; do printf "%-15s %s\n" "$f" "$(cat $f 2>/dev/null)"; done
    docker ps --filter name=ceplife- --format "{{.Names}}\t{{.Status}}\t{{.Image}}"'
  exit 0
fi

if [[ "$mode" == "deploy" ]]; then
  [[ -z "$(git status --porcelain)" ]] || { echo "çalışma alanı temiz değil; commit'le ya da geri al" >&2; exit 1; }
  git fetch -q origin main
  sha="$(git rev-parse origin/main)"
  if [[ "$(git rev-parse HEAD)" != "$sha" ]]; then
    echo "HEAD origin/main ile aynı değil. Yayınlanacak olan: $(git log -1 --format='%h %s' "$sha")" >&2
    echo "Önce main'e geçip push et (git switch main && git push), sonra tekrar çalıştır." >&2
    exit 1
  fi
  if [[ "$(git config --get ceplife.gate-passed 2>/dev/null)" != "$sha" ]]; then
    echo "Bu commit için 'npm run gate' geçmemiş. Önce: npm run gate" >&2
    exit 1
  fi
  echo "Yayınlanıyor: $(git log -1 --format='%h %s' "$sha") -> ${target}"
  remote_cmd="set -e
    cd /srv/ceplife/app
    git fetch -q origin main
    git checkout -q main
    git merge -q --ff-only origin/main
    test \"\$(git rev-parse HEAD)\" = ${sha}
    exec bash ops/deploy/deploy.sh ${sha}"
else
  remote_cmd="exec bash /srv/ceplife/app/ops/deploy/rollback.sh"
fi

# Run detached on the server with a lock and a log, then follow the log.
log_name="${mode}-$(date +%Y%m%d-%H%M%S).log"
launcher=$(cat <<EOF
set -e
install -d -m 700 /srv/ceplife/deploy /srv/ceplife/deploy/logs
cd /srv/ceplife/deploy/logs
exec 9>/srv/ceplife/deploy/lock
flock -n 9 || { echo "başka bir deploy/rollback çalışıyor"; exit 3; }
log=/srv/ceplife/deploy/logs/${log_name}
: >"\$log"
run=\$(mktemp /srv/ceplife/deploy/logs/run-XXXXXX.sh)
cat >"\$run" <<'RUNCMD'
${remote_cmd}
RUNCMD
ln -sfn "\$log" /srv/ceplife/deploy/logs/son.log
setsid nohup bash "\$run" >"\$log" 2>&1 </dev/null &
pid=\$!
ls -1t /srv/ceplife/deploy/logs/*.log 2>/dev/null | tail -n +21 | xargs -r rm -f
ls -1t /srv/ceplife/deploy/logs/run-*.sh 2>/dev/null | tail -n +21 | xargs -r rm -f
tail -n +1 -f --pid=\$pid "\$log" || true
wait \$pid
EOF
)

set +e
remote "bash -s" <<<"$launcher"
rc=$?
set -e
if (( rc == 255 )); then
  echo "SSH bağlantısı koptu; işlem sunucuda sürüyor. İzlemek için:" >&2
  echo "  ssh ${target} tail -f /srv/ceplife/deploy/logs/son.log" >&2
fi
exit "$rc"
