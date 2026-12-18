# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

# yt-mcp under `wrangler dev`, fully local: no Cloudflare account, no login, nothing deployed.
# workerd needs glibc, so a Debian base, not Alpine.
FROM node:24-bookworm-slim

# Google's APIs are called over HTTPS from workerd.
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*

WORKDIR /app
RUN mkdir /data && chown node:node /app /data
USER node

COPY --chown=node:node package.json package-lock.json ./
RUN npm ci --no-audit --no-fund && npm cache clean --force
COPY --chown=node:node . .
RUN npm run build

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
# ENCRYPTION_KEY and MCP_KEY come from the container's environment (wrangler.jsonc's secrets.required).
CMD ["npx", "wrangler", "dev", "--ip", "0.0.0.0", "--port", "8787", "--persist-to", "/data", "--show-interactive-dev-session=false"]
