# 05: README, compose and a check of Claude Code's OAuth from the devcontainer

Spec: `../spec.md` (story 20; "Docker", "Further Notes").

**What to build:** `compose.yaml` and the README without `keys.env` or `MCP_KEY`: start, read the setup code with `docker compose logs`, set up, sign in, `claude mcp add --transport http yt-mcp http://host.docker.internal:8787/mcp` and approve in the browser. Recovery with `YT_MCP_SETUP=1`.

**Blocked by:** 06

**Status:** ready-for-agent

- [ ] The README covers a fresh start to a first upload with no key handled by hand
- [ ] Human check: Claude Code in the devcontainer completes the OAuth sign-in against the container on the host
