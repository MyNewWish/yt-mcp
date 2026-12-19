# 05: README, compose and a check of Claude Code's OAuth from the devcontainer

Spec: `../spec.md` (story 20; "Docker", "Further Notes").

**What to build:** `compose.yaml` and the README without `keys.env` or `MCP_KEY`: start, read the setup code with `docker compose logs`, set up, sign in, `claude mcp add --transport http yt-mcp http://host.docker.internal:8787/mcp` and approve in the browser. Recovery with `YT_MCP_SETUP=1`.

**Blocked by:** 06

**Status:** ready-for-human

- [x] The README covers a fresh start to a first upload with no key handled by hand
- [ ] Human check: Claude Code in the devcontainer completes the OAuth sign-in against the container on the host

## Notes

- `compose.yaml` passes only optional variables: `ENCRYPTION_KEY` and `YT_MCP_SETUP`. The README starts with `docker compose up -d --build`, reads the setup code with `docker compose logs yt-mcp | grep "setup code"`, explains the three ways in (Google, GitHub, no sign-in), and adds Claude Code with `claude mcp add --transport http yt-mcp http://host.docker.internal:8787/mcp` and no header.
- With sign-in, approving a client happens on `http://localhost:8787` even when Claude Code called `host.docker.internal` (ticket 04's Notes).
- Left for the owner: on the host, `docker compose up -d --build`, setup with the code from the log, and a sign-in in the browser. Then, from the devcontainer, `claude mcp add` against `host.docker.internal`: check that Claude Code's browser sign-in completes (its callback is a loopback port inside the devcontainer, which VS Code must forward) and that a first upload works, once with sign-in and once with no sign-in.
