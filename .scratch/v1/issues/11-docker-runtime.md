# 11: Docker image and local runtime

Spec: `../spec.md` ("Runtime"); user stories 1–4, 8. Comes after every feature: until then everything runs with `npm run dev` in the devcontainer.

**What to build:** a Dockerfile on a glibc Node base that builds the dashboard and runs `wrangler dev` with local persistence under `/data`; a compose file (or a documented `docker run`) with a named volume on `/data` and both ports published on 127.0.0.1 only; `ENCRYPTION_KEY` and `MCP_KEY` passed as container environment variables instead of `.dev.vars`. `wrangler dev` never contacts Cloudflare (no login, no remote bindings, telemetry off).

**Blocked by:** 10

**Status:** ready-for-human

- [ ] `docker compose up` on a machine with only Docker serves the dashboard on 127.0.0.1
- [ ] Data survives `docker compose down && docker compose up`
- [x] Keys given to the container reach the Worker; none is baked into the image
- [x] No network call to Cloudflare at start (checked with the container's traffic or wrangler's logs)
- [ ] Image size recorded in the README
- [ ] Human check (no Docker in the devcontainer): the owner runs it on the host and ticks the boxes above

## Notes

- `Dockerfile` (node:24-bookworm-slim, runs as `node`), `.dockerignore` (no `.dev.vars`, `.env`, state or `.git` in the image) and `compose.yaml` (named volume on `/data`, `127.0.0.1:8787` only, keys from `--env-file` kept outside the repo).
- Only one port is published: the dashboard and `/mcp` share 8787. The inspector (9229) stays inside the container.
- Keys: `wrangler.jsonc` lists `secrets.required: [ENCRYPTION_KEY, MCP_KEY]`, so wrangler takes exactly those two from the process environment ("Using secrets defined in process.env") and nothing else from it. Checked by running the container's command in the devcontainer without `.dev.vars`: setup reports ready.
- No Cloudflare at start: `WRANGLER_SEND_METRICS=false`, `CLOUDFLARE_CF_FETCH_ENABLED=false` (no `cf.json` download), `WRANGLER_HIDE_BANNER=true` (no npm update check). `strace -e connect` over a start and a request shows only 127.0.0.1 connections and no DNS.
- `X_LOCAL_EXPLORER=false`: wrangler 4.175 otherwise serves a Local Explorer API (D1 rows, R2 objects) at `/cdn-cgi/local/explorer/api` on the same port, unauthenticated. With it off, that path falls through to the dashboard.
- Image size not measured (no Docker here): the base is about 230 MB and `node_modules` about 400 MB, so expect about 650 MB. The owner records the real figure from `docker image ls yt-mcp`.
- Left for the owner on the host: `docker compose up`, the dashboard on 127.0.0.1:8787, data surviving `down`/`up`, the image size.
