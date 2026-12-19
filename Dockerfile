# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

# yt-mcp under `wrangler dev`, fully local: no Cloudflare account, no login, nothing deployed.
# workerd needs glibc, so a Debian base, not Alpine.

# ---------- build: every dev dependency, then a bundled Worker and the built dashboard ----------
FROM node:24-bookworm-slim AS build
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build \
 && npx wrangler deploy --dry-run --outdir /out/app \
 && rm /out/app/README.md \
 && node scripts/runtime-config.mjs /out/app ../dist \
 && cp -r dist /out/dist \
 && node -p "require('./package-lock.json').packages['node_modules/wrangler'].version" > /out/wrangler-version

# ---------- runtime: only wrangler (with its workerd), the bundled Worker and the dashboard files ----------
FROM node:24-bookworm-slim

# Google's APIs are called over HTTPS from workerd.
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*

RUN mkdir -p /app/app /data && chown -R node:node /app /data
USER node
WORKDIR /app/app

# The lockfile's wrangler version; wrangler pins its own workerd and miniflare.
COPY --from=build /out/wrangler-version /tmp/wrangler-version
RUN echo '{"private":true}' > package.json \
 && npm install --no-audit --no-fund --no-save "wrangler@$(cat /tmp/wrangler-version)" \
 && npm cache clean --force
COPY --from=build --chown=node:node /out/dist /app/dist
COPY --from=build --chown=node:node /out/app ./

# Never reach Cloudflare at start: no telemetry, no request.cf download, no banner (its npm update check).
# Also off: wrangler's Local Explorer, which would serve the database and videos on the published port.
ENV WRANGLER_SEND_METRICS=false \
    CLOUDFLARE_CF_FETCH_ENABLED=false \
    WRANGLER_HIDE_BANNER=true \
    X_LOCAL_EXPLORER=false \
    X_LOCAL_OBSERVABILITY=false \
    CI=true

# Everything saved (database, videos, Durable Objects) lives in /data: mount a volume there.
VOLUME /data
EXPOSE 8787
# ENCRYPTION_KEY, optional, comes from the container's environment (wrangler.json's vars).
CMD ["./node_modules/.bin/wrangler", "dev", "--ip", "0.0.0.0", "--port", "8787", "--persist-to", "/data", "--show-interactive-dev-session=false"]
