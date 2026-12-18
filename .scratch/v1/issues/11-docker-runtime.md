# 11: Docker image and local runtime

Spec: `../spec.md` ("Runtime"); user stories 1–4, 8. Comes after every feature: until then everything runs with `npm run dev` in the devcontainer.

**What to build:** a Dockerfile on a glibc Node base that builds the dashboard and runs `wrangler dev` with local persistence under `/data`; a compose file (or a documented `docker run`) with a named volume on `/data` and both ports published on 127.0.0.1 only; `ENCRYPTION_KEY` and `MCP_KEY` passed as container environment variables instead of `.dev.vars`. `wrangler dev` never contacts Cloudflare (no login, no remote bindings, telemetry off).

**Blocked by:** 10

**Status:** ready-for-agent

- [ ] `docker compose up` on a machine with only Docker serves the dashboard on 127.0.0.1
- [ ] Data survives `docker compose down && docker compose up`
- [ ] Keys given to the container reach the Worker; none is baked into the image
- [ ] No network call to Cloudflare at start (checked with the container's traffic or wrangler's logs)
- [ ] Image size recorded in the README
- [ ] Human check (no Docker in the devcontainer): the owner runs it on the host and ticks the boxes above
