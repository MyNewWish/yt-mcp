# 08: The distroless image

**What to build:** A two-stage Dockerfile. The build stage runs `npm ci`, the vite build and the esbuild bundle. The runtime stage is `gcr.io/distroless/nodejs24-debian12:debug-nonroot` with only the bundle and the built dashboard; `/data` is a volume the non-root user owns, port 8787 is exposed, and the command runs Node on the bundle. `compose.yaml` and `compose.dev.yaml` keep their service, port and volume, and drop the wrangler environment variables. The publish workflow builds this Dockerfile for amd64 and arm64, unchanged otherwise.

**Blocked by:** 07

**Status:** ready-for-agent

- [ ] The image builds for amd64 and arm64 in the publish workflow (a manual run, publishing only the `main` tag)
- [ ] The runtime image has no `node_modules`, npm or build tools, and runs as non-root
- [ ] Checked by hand: under 180 MB unpacked; `docker exec -it yt-mcp sh` opens a shell; the setup code is in `docker logs`
- [ ] Checked by hand against real YouTube: setup, connect a Google account, post a video with a thumbnail, the file deleted after upload
- [ ] A v2 container on a v1 volume starts as a fresh install
