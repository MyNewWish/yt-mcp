# SPDX-License-Identifier: AGPL-3.0-only
# Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

# yt-mcp as one bundled Node server on Google's distroless Node 24: no npm, no node_modules, no build tools.

# ---------- build: every dev dependency, then the built dashboard and the bundled server ----------
# The output is plain JavaScript and static files, so the build runs on the builder's own platform.
FROM --platform=$BUILDPLATFORM node:24-bookworm-slim AS build
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build && npm run bundle \
 && mkdir -p /out/data && cp -r build dist /out/

# ---------- runtime: the bundle beside the dashboard (the server serves ../dist from its own folder) ----------
# The debug variant adds BusyBox, so `docker exec -it yt-mcp sh` gives a shell. It runs as uid 1000, the
# owner of a v1 volume's files and the user the unwritable-folder message names.
FROM gcr.io/distroless/nodejs24-debian12:debug-nonroot
USER 1000:1000
COPY --from=build /out/build /app/build
COPY --from=build /out/dist /app/dist
# Everything saved (database, videos) lives in /data: a new named volume starts with this owner.
COPY --from=build --chown=1000:1000 /out/data /data
VOLUME /data
EXPOSE 8787
# ENCRYPTION_KEY and YT_MCP_SETUP, both optional, come from the container's environment.
ENTRYPOINT ["/nodejs/bin/node"]
CMD ["/app/build/server.mjs"]
