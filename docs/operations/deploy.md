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

## Configuration

- `/srv/ceplife/shared/.env` is the only env file. Each deploy renders, root-only:
  - `container.env` for the container. `HOSTNAME`, `PORT`, `NODE_ENV` and
    `TRUST_PROXY_IP_HEADERS` are set by the deploy itself.
  - `build.env` with the public build-time keys (`NEXT_PUBLIC_*`,
    `CLOUDINARY_CLOUD_NAME`, `MEDIA_PUBLIC_BASE_URL`), passed to the build as a
    BuildKit secret.
- After changing any value in `.env`, run `npm run deploy` again. If a public
  build value changed, a new image is built; otherwise the same image is started
  with the new values.
- Media (`/srv/ceplife/media`) and tmp are bind mounts. The container runs as
  the host `ceplife` user (999:988), so files keep their owner. nginx serves
  `media.ceplife.com` straight from disk, except `/private/`.
- Alerts, reports and cron (all optional; nothing breaks when unset):
  - `ALERT_EMAIL`: developer address (comma separated list allowed) for
    operational alerts from the app and from the host monitor. Unset: no
    alert mails.
  - `ALERT_MAX_PER_HOUR` (default 20): cap on app alerts per hour; the same
    alert is sent at most once per 10 minutes.
  - `TELEGRAM_BOT_TOKEN` + `TELEGRAM_CHAT_ID`: optional second alert channel.
  - `APP_ENV_NAME`: optional tag in alert subjects (for example `staging`).
  - `REPORT_EMAIL_CC`: copy of the monthly report (it goes to
    `MAIL_ADMIN_INBOX`).
  - `CRON_SECRET`: bearer token for `/api/cron/*`; falls back to
    `MNG_CRON_SECRET`. Unset: the monthly report endpoint refuses every call.
  - Host monitor thresholds: `MONITOR_DISK_PERCENT` (85),
    `MONITOR_MIN_AVAILABLE_MB` (300), `MONITOR_BACKUP_MAX_AGE_HOURS` (30),
    `MONITOR_TLS_MIN_DAYS` (14).
  - `SENTRY_DSN` is no longer read.

## Monitoring

Three layers, all mailing `ALERT_EMAIL`:

1. **App alerts** (`src/server/services/alertService.js`): unhandled server
   errors and 5xx responses (including failed payment starts), payments parked
   for manual review and orphan payments, database connect failures and
   repeated disconnects (3 in 10 minutes), a failed monthly report. Code that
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
   State: `/var/lib/ceplife-monitor`.
   The same install adds `ceplife-monthly-report.timer` (1st of the month,
   09:00 Europe/Istanbul), which calls `/api/cron/monthly-report`. The report
   is sent once per month; `?force=1` sends it again, `?preview=1` returns the
   HTML without sending, `?period=YYYY-MM` picks another month. By hand:
   `/opt/ceplife-ops/monitor/ceplife-monthly-report.sh [force]`.
3. **Outside check (recommended, set up by hand):** the host monitor cannot
   report a server that is down. Add a free external uptime check (for
   example UptimeRobot, 5-minute keyword monitor) on
   `https://www.ceplife.com/api/health` looking for `"ok":true`, alerting the
   same address.

nginx access logs use the `ceplife_timed` format
(`ops/nginx/ceplife-log-format.conf`, installed in `/etc/nginx/conf.d/`):
host, total time (`rt=`) and time spent in the app (`urt=`).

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
