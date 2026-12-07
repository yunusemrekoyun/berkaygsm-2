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
