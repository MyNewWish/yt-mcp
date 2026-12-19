# 08: The distroless image

**What to build:** A two-stage Dockerfile. The build stage runs `npm ci`, the vite build and the esbuild bundle. The runtime stage is `gcr.io/distroless/nodejs24-debian12:debug-nonroot` with only the bundle and the built dashboard; `/data` is a volume the non-root user owns, port 8787 is exposed, and the command runs Node on the bundle. `compose.yaml` and `compose.dev.yaml` keep their service, port and volume, and drop the wrangler environment variables. The publish workflow builds this Dockerfile for amd64 and arm64, unchanged otherwise.

**Blocked by:** 07

**Status:** ready-for-human

- [x] The image builds for amd64 and arm64 in the publish workflow (a manual run, publishing only the `main` tag)
- [x] The runtime image has no `node_modules`, npm or build tools, and runs as non-root
- [ ] Checked by hand: under 180 MB unpacked; `docker exec -it yt-mcp sh` opens a shell; the setup code is in `docker logs`
- [ ] Checked by hand against real YouTube: setup, connect a Google account, post a video with a thumbnail, the file deleted after upload
- [ ] A v2 container on a v1 volume starts as a fresh install

## Comments

- Done (08): two-stage `Dockerfile`. The build stage (`node:24-bookworm-slim`, on `$BUILDPLATFORM` since the output is plain JS and static files) runs `npm ci`, `npm run build`, `npm run bundle`. The runtime is `gcr.io/distroless/nodejs24-debian12:debug-nonroot` with `/app/build/server.mjs`, `/app/dist/` and an empty `/data` owned by 65532 (the uid `describeDataFolderProblem` names); `VOLUME /data`, `EXPOSE 8787`, `ENTRYPOINT ["/nodejs/bin/node"]`, `CMD ["/app/build/server.mjs"]`. Compose files and the workflow needed no change (no wrangler variables were left in them).
- Built by a manual workflow run on branch `v2-08` (https://github.com/MyNewWish/yt-mcp/actions/runs/50466309210, success), which published only the tag `v2-08`, not `main` or `latest`.
- Measured from the registry: amd64 54.5 MB compressed, 152.9 MB unpacked; arm64 54.1 MB compressed, 160.9 MB unpacked (unpacked = the layers' tar streams, a slight overestimate). Config: user 65532, the entrypoint and cmd above, volume `/data`, port 8787, no extra env. The amd64 file list (all 23 layers) has no `node_modules`, npm, npx, corepack or compiler; `/busybox/sh` is there; `data/` is 65532:65532.
- `node:sqlite` on Node 24.24.0 (latest 24, what distroless tracks) prints no experimental warning, so nothing is silenced.
- Owner checks left (need Docker):
  - Shell and log: `docker run -d --name yt-mcp -p 127.0.0.1:8787:8787 -v yt-mcp-v2test:/data ghcr.io/mynewwish/yt-mcp:v2-08`, then `docker logs yt-mcp` (setup code), `docker exec -it yt-mcp sh` then `ls -la /data; node --version` inside it; `docker image inspect ghcr.io/mynewwish/yt-mcp:v2-08 --format '{{.Size}}'` (under 180 MB).
  - Real YouTube: at http://localhost:8787 finish setup with the logged code, connect a Google account, post a video with a thumbnail, then `docker exec yt-mcp ls /data/media` shows the file gone after upload.
  - v1 volume: `docker compose down` (v1, volume `yt-mcp_yt-mcp-data` kept), then `docker run -d --name yt-mcp -p 127.0.0.1:8787:8787 -v yt-mcp_yt-mcp-data:/data ghcr.io/mynewwish/yt-mcp:v2-08` and `docker logs yt-mcp`: a new setup code and the setup page, no data folder problem. Likely to fail: v1 made `/data` owned by `node` (uid 1000), so a v1 volume is probably not writable by 65532 and setup names `data_folder_unwritable`. Then `docker run --rm -v yt-mcp_yt-mcp-data:/data busybox chown -R 65532:65532 /data` is the fix to document.
