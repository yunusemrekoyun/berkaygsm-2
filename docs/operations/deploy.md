# Deploy

The site runs as one Docker container on the VPS, behind nginx on the host.
nginx sends traffic to `ceplife_app`, defined in
`/etc/nginx/conf.d/ceplife-upstream.conf`, which points at one of two slots:
blue (`127.0.0.1:3001`) or green (`127.0.0.1:3002`).

## Release

```bash
npm run gate      # lint, tests, production build; records the commit
git push origin main
npm run deploy    # ops/deploy/update.sh
```

`update.sh` refuses to run if the tree is dirty, HEAD is not `origin/main`, or
the gate has not passed for that commit. On the server (`ops/deploy/deploy.sh`):

1. pull `main` into `/srv/ceplife/app` and check it is the expected commit
2. build `ceplife-web:<sha>-<build env hash>` in a builder capped at 1 CPU / 3 GB
   (skipped if that exact image exists; changing a public build value gives a new tag)
3. `mongodump` via the backup job (`--local`); no dump, no deploy
4. start the new image in the idle slot and wait for `/api/health` (DB up) and `/`
5. point nginx at it (`nginx -t` first), then check `https://www.ceplife.com/api/health`
6. record the release, then stop the old slot's container; it stays on disk for rollback

Before building, the deploy checks that the config nginx actually loads sends
the site through `ceplife_app`. If anything fails before step 5, traffic never
moved and the half-started container is removed. If the public check in step 5
fails, nginx is pointed back at the old slot. A new container only gets a
restart policy once it serves traffic.

The run happens in the background on the server; the laptop only follows the
log, so a dropped connection does not stop it. Logs:
`/srv/ceplife/deploy/logs/` (`son.log` is the latest).

## Rollback and status

```bash
npm run deploy -- --rollback   # previous release back in seconds, no build
npm run deploy -- --status
```

`update.sh` opens one plain `ssh` connection to `CEPLIFE_SSH` (default
`root@72.60.181.136`) per run, so password login asks once. An `~/.ssh/config`
entry with a key (`IdentityFile`, `IdentitiesOnly yes`) avoids that prompt.

## Configuration

- `/srv/ceplife/shared/.env` is the only env file. Each deploy renders, root-only:
  - `container.env` for the container. `HOSTNAME`, `PORT`, `NODE_ENV`,
    `TRUST_PROXY_IP_HEADERS`, `MEDIA_ROOT_DIR` and `MEDIA_TMP_DIR` are set by
    the deploy itself (values in `.env` for these keys are ignored).
  - `build.env` with the public build-time keys (`NEXT_PUBLIC_*`,
    `CLOUDINARY_CLOUD_NAME`, `MEDIA_PUBLIC_BASE_URL`), passed to the build as a
    BuildKit secret. BuildKit does not put secret contents in the cache key,
    so the deploy also passes the sha256 of `build.env` as the
    `BUILD_ENV_HASH` build arg: a changed value re-runs `npm run build` instead
    of reusing a cached build with the old values.
- After changing any value in `.env`, run `npm run deploy` again. If a public
  build value changed, a new image is built; otherwise the same image is started
  with the new values.
- Media (`/srv/ceplife/media`) and tmp (`/srv/ceplife/tmp`) are bind mounts;
  the deploy points `MEDIA_ROOT_DIR` / `MEDIA_TMP_DIR` at them, so uploads
  never land inside the container. The container runs as
  the host `ceplife` user (999:988), so files keep their owner. nginx serves
  `media.ceplife.com` straight from disk, except `/private/`.
- Alerts, reports and cron (all optional; nothing breaks when unset):
  - `ALERT_EMAIL`: developer address (comma separated list allowed) for
    operational alerts from the app and from the host monitor. Unset: no
    alert mails.
  - `ALERT_MAX_PER_HOUR` (default 20): cap on app alerts per hour; the same
    alert is sent at most once per 10 minutes (API error alerts: once per
    hour; MNG sync and MNG config alerts: once per 6 hours).
  - `ALERT_EMAIL_MAX_PER_HOUR` (default 6) and `ALERT_EMAIL_MAX_PER_DAY`
    (default 40): stricter caps for non-critical alert e-mails. They go
    through the shop's Gmail account, which also sends order mails (plain
    Gmail allows about 500 mails a day), so an error storm must not use up
    that quota. Alerts over the cap are logged and counted in the next alert
    mail.
  - `ALERT_CRITICAL_EMAIL_MAX_PER_DAY` (default 20): separate daily budget
    for critical alerts. Critical alerts skip the two caps above, so up to
    this many extra mails a day can go through Gmail. Lower it together with
    `ALERT_EMAIL_MAX_PER_DAY` if the quota is tight.
  - `TELEGRAM_BOT_TOKEN` + `TELEGRAM_CHAT_ID`: optional second alert channel.
  - `APP_ENV_NAME`: optional tag in alert subjects (for example `staging`).
  - `REPORT_EMAIL_CC`: copy of the monthly report (it goes to
    `MAIL_ADMIN_INBOX`).
  - `CRON_SECRET`: bearer token for `/api/cron/*`; falls back to
    `MNG_CRON_SECRET`. Unset: the monthly report endpoint refuses every call.
  - Host monitor thresholds: `MONITOR_DISK_PERCENT` (85),
    `MONITOR_MIN_AVAILABLE_MB` (300), `MONITOR_BACKUP_MAX_AGE_HOURS` (30),
    `MONITOR_TLS_MIN_DAYS` (14).
  - `LOW_STOCK_THRESHOLD` (default 3): a product whose stock drops to or
    below this raises an admin low-stock notification; empty, non-integer or
    negative values fall back to 3.
  - `SENTRY_DSN` is no longer read.
  - `PAYNET_MAX_OPEN_SESSIONS_PER_CUSTOMER` (default 5): open payment
    sessions (each holds stock) one account or guest e-mail may have at the
    same time.
  - `PAYNET_MAX_OPEN_SESSIONS_PER_IP` (default 10): payment sessions one
    client IP (IPv6: one /64) may start within 10 minutes; a loose burst cap
    so customers sharing a mobile or office IP are not blocked.
  - `RATE_LIMIT_ACCOUNT_PASSWORD_MAX` (default 10, per account and client IP)
    and `RATE_LIMIT_ACCOUNT_PASSWORD_GLOBAL_MAX` (default 100, per account):
    wrong passwords before login/password change is blocked for 15 minutes.
    Past the account-wide cap only a client with no failure in the window
    gets one try; `RATE_LIMIT_ACCOUNT_PASSWORD_HARD_MAX` (default 3x the
    global max) then blocks every client for the rest of the window.
    `RATE_LIMIT_ACCOUNT_PASSWORD_WINDOW_MS` (default 900000) sets that window.
  - `RATE_LIMIT_PASSWORD_RESET_EMAIL_MAX` / `_WINDOW_MS` (3 / 3600000):
    password reset requests per e-mail address; `RATE_LIMIT_PASSWORD_RESET_IP_MAX`
    / `_WINDOW_MS` (10 / 900000): per client IP.
  - `RATE_LIMIT_PAYMENT_STATUS_MAX` (default 60): payment status polls per
    client per minute.
  - `PAYNET_MAINTENANCE_TIMER`: leave unset in production. `off` turns off the
    in-process timer that expires payment sessions and releases their held
    stock (for tests or one-off scripts only).
  - `MNG_TRACKING_URL_TEMPLATE`: optional, must contain `{barcode}`. Used when
    MNG returns no tracking URL; unset, those shipments have no tracking link
    in mails. `MNG_SYNC_BATCH_SIZE` (25) and `MNG_SYNC_TIME_BUDGET_MS` (55000)
    tune each mng-sync run.
- Backup and cron (host jobs, read from the same `.env`):
  - `BACKUP_RCLONE_REMOTE`: rclone target for the Drive copy (unset: no Drive
    copy, logged; the local dump then counts as the successful backup the
    host monitor checks). `BACKUP_LOCAL_KEEP_DAYS` (30), `BACKUP_REMOTE_KEEP_DAYS`
    (90), `BACKUP_DB_NAME` (default: from `MONGODB_URI`).
  - `BACKUP_ALERT_EMAIL` / `CRON_ALERT_EMAIL`: optional overrides of
    `ALERT_EMAIL` for backup and cron failure mails.
  - `MNG_SYNC_URL`: default `https://www.ceplife.com/api/cron/mng-sync`.
  - Install as root from a checkout: `bash ops/backup/install.sh` (daily
    backup, 04:00) and `bash ops/cron/install.sh`
    (`ceplife-mng-sync.timer`, every 30 minutes; needs `CRON_SECRET` or
    `MNG_CRON_SECRET`).

## Monitoring

Three layers, all mailing `ALERT_EMAIL`. A failed backup is also mailed by its
systemd `OnFailure` hook (`BACKUP_ALERT_EMAIL` overrides the recipient). The MNG
sync script mails `CRON_ALERT_EMAIL`, else `BACKUP_ALERT_EMAIL`, else
`ALERT_EMAIL` after 4 failed runs in a row (about 2 hours), at most once a day
until a run succeeds. An HTTP 502 "aborted" answer is not counted because the
app has already sent its own alert.

1. **App alerts** (`src/server/services/alertService.js`): unhandled server
   errors and 5xx responses (including failed payment starts), payments parked
   for manual review and orphan payments, database connect failures and
   repeated disconnects (3 in 10 minutes) or no reconnect within 2 minutes,
   a failed monthly report. Code that
   calls outside services reports failures with `notifyIntegrationFailure`
   (MNG, SMS). A broken SMTP account cannot mail about itself: `sendEmail`
   logs `Mail send failed`, and the host monitor watches for that line.
2. **Host monitor** (`ops/monitor`, install with `bash ops/monitor/install.sh`
   as root): every 5 minutes checks `/api/health` (alert after 2 failed runs
   in a row), the active container (stopped, or restarted without a deploy),
   disk above 85 %, available memory below 300 MB, last backup older than
   30 hours, TLS certificate expiring within 14 days, and 2 or more
   `Mail send failed` lines since the last run. One mail per problem, again
   every 6 hours while it lasts, and a "DÜZELDİ" mail when it is over. Its
   mails go through the same Gmail account with curl, so when that account is
   broken the mail-failure alert only reaches `journalctl -u ceplife-monitor`.
   The host scripts drop any spaces in `MAIL_APP_PASSWORD` (Google shows app
   passwords in groups of four). A failed alarm test with `curl exit 67` in
   the journal means the SMTP login itself failed: check the app password.
   State: `/var/lib/ceplife-monitor`.
   The same install adds `ceplife-monthly-report.timer` (1st of the month,
   09:00 Europe/Istanbul), which calls `/api/cron/monthly-report`. The report
   is sent once per month; `?force=1` sends it again, `?preview=1` returns the
   HTML without sending, `?period=YYYY-MM` picks another month. By hand:
   `/opt/ceplife-ops/monitor/ceplife-monthly-report.sh [force]`.
3. **Outside check (set up by hand, in place since 2026-12-08):** the host
   monitor cannot report a server that is down. A free UptimeRobot HTTP
   monitor on the shop's account checks `https://www.ceplife.com/api/health`
   every 5 minutes; that endpoint answers 503 when the database is down, so no
   keyword match is needed. The free plan alerts only the account's own
   address.

Cases where the app alert alone is not enough:

- A crash (uncaught exception) ends the process before the app's alert mail
  can go out. It is reported by the host monitor's "Uygulama yeniden başladı"
  mail when the container restarts. A host reboot (planned or by Hostinger)
  does not trigger this mail: the monitor compares the kernel boot id.
- A database that goes down and stays down fires only one disconnect event.
  The app sends "Veritabanı bağlantısı geri gelmedi" after 2 minutes without
  a reconnect, and `/api/health` fails, which the host monitor reports after
  2 runs.

nginx access logs of the shop vhost go to `/var/log/nginx/ceplife.access.log`
(media: `media.ceplife.access.log`) in the `ceplife_timed` format
(`ops/nginx/ceplife-log-format.conf`, installed in `/etc/nginx/conf.d/`):
the standard combined format followed by `host=`, total time (`rt=`) and time
spent in the app (`urt=`). The default logrotate rule (`/var/log/nginx/*.log`)
covers both files.

Status 2026-12-08: this format is in the repo files only; the live vhosts
still use nginx's default format. To enable it, take a fresh `/etc/nginx`
backup, `install -m 644 ops/nginx/ceplife-log-format.conf /etc/nginx/conf.d/`,
add `access_log /var/log/nginx/ceplife.access.log ceplife_timed;` to the vhost
(keep `proxy_pass http://ceplife_app;`), then `nginx -t && systemctl reload nginx`.

## One-time maintenance scripts

`ops/maintenance/*.mjs` (e.g. `anonymize-visit-events.mjs`,
`release-leaked-reservations.mjs`) run against the production database. The
runtime image has no `ops/` or `src/`, so use the builder stage with the
capped build environment (never a plain `docker build` on the live host):

```bash
cd /path/to/release/checkout
docker buildx build --builder ceplife-builder --load --target builder -t ceplife-ops .
docker run --rm [--network host] \
  -v "$PWD/ops:/app/ops:ro" \
  -v /srv/ceplife/shared/.env:/srv/ceplife/shared/.env:ro \
  ceplife-ops node ops/maintenance/<script>.mjs          # dry run, read the report
# then the same command with --apply
```

Add `--network host` when `MONGODB_URI` points at the host. This build has no
`BUILD_ENV_HASH` (default `none`), so it never shares its `npm run build`
layer with a deploy build.

These scripts run with plain Node, outside Next: `bootstrapRuntime()` registers
a resolve hook (`ops/runtime/nextResolveHook.mjs`) so services that import
`next/cache` still load. Their cache invalidation is only queued and logged, so
the live site shows changed stock after its own revalidate window (60-300 s)
or the next deploy.

## Server security

- SSH: root with password, plus a backup key kept off the repo by the
  developer. fail2ban guards sshd with `ops/security/ceplife-sshd.local`
  (5 failures in 10 minutes ban the IP for 30 minutes; install steps are in
  the file). Unban: `fail2ban-client set sshd unbanip <ip>`. If SSH is
  unreachable, Hostinger's browser console (hPanel, VPS, "Web konsolu") still
  works.
- `/srv/ceplife/shared/.env` is root:ceplife 640; rendered env files are 600.

## One-time server setup

`ops/deploy/server-setup.sh` (as root) does the following:

- installs Docker
- creates a build environment capped at 1 CPU / 3 GB
- adds 2 GB swap
- makes `/srv/ceplife/shared/.env` root:ceplife 640
- clones the repo to `/srv/ceplife/app`
- creates the upstream file pointing at the old PM2 process (`:3000`)
- switches the vhosts to `proxy_pass http://ceplife_app`
- stops serving `/private/` on the media host

It does not move traffic. The first `npm run deploy` does that: it moves
traffic from PM2 to the blue slot, then stops and disables PM2 (its files stay).
Until the next deploy, `--rollback` brings PM2 back from its saved process list.

The first deploy ran on 2026-12-08 (blue slot). The old PM2 release folders
(`/srv/ceplife/releases`, about 9 GB) and source copies (`/root/berkaygsm-clone`,
`/home/ceplife/app-src`) are still on disk; remove them after a second deploy,
when rollback no longer targets PM2.
