# syntax=docker/dockerfile:1.7
# CepLife web image. Built on the VPS by ops/deploy/deploy.sh.
#
# Public build-time values (NEXT_PUBLIC_*, CLOUDINARY_CLOUD_NAME,
# MEDIA_PUBLIC_BASE_URL) come in as a BuildKit secret file so the build reads
# them without them ending up in image layers or history. Runtime secrets are
# never part of the build; the container gets them from the env file.

ARG NODE_IMAGE=node:22-bookworm-slim

FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm \
    npm ci --no-audit --no-fund --fetch-retries=5

FROM ${NODE_IMAGE} AS builder
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1 NODE_ENV=production
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# BuildKit leaves secret contents out of the cache key. The deploy passes the
# sha256 of build.env here, so a changed public value re-runs the build step
# instead of reusing a cached one built with the old (or no) values.
ARG BUILD_ENV_HASH=none
RUN --mount=type=secret,id=buildenv,required=false \
    echo "build env ${BUILD_ENV_HASH}" >/dev/null; \
    if [ -f /run/secrets/buildenv ]; then set -a; . /run/secrets/buildenv; set +a; fi; \
    npm run build

FROM ${NODE_IMAGE} AS runner
# ffmpeg/ffprobe: video uploads (localProvider spawns them).
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg \
 && rm -rf /var/lib/apt/lists/*
# Same uid/gid as the host "ceplife" user that owns /srv/ceplife/media.
ARG APP_UID=999
ARG APP_GID=988
RUN groupadd -g "${APP_GID}" ceplife \
 && useradd -u "${APP_UID}" -g "${APP_GID}" -M -s /usr/sbin/nologin ceplife
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
COPY --from=builder --chown=ceplife:ceplife /app/.next/standalone ./
COPY --from=builder --chown=ceplife:ceplife /app/.next/static ./.next/static
COPY --from=builder --chown=ceplife:ceplife /app/public ./public
RUN install -d -o ceplife -g ceplife /app/.next/cache
USER ceplife
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "server.js"]
