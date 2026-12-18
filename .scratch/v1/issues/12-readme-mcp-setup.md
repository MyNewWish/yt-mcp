# 12: README: run it and connect the MCP

Spec: `../spec.md` (Solution, "Further Notes").

**What to build:** a README covering: what yt-mcp is; running it with Docker (volume, keys, 127.0.0.1 ports); the Google Cloud Connector App setup and the API audit note (unaudited projects upload as private); connecting Channels and Field settings; adding the MCP to Claude Code in a devcontainer at `http://host.docker.internal:<port>/mcp` with the bearer key; why the devcontainer must not get the Docker socket or the volume; quota (about six uploads a day per Google Cloud project, current unit cost checked).

**Blocked by:** 11

**Status:** ready-for-human

- [x] A reader with only Docker and a Google Cloud project can follow it to a first upload
- [ ] Human check: `host.docker.internal` reaches the 127.0.0.1-bound port from the WSL2 devcontainer, and Claude Code's MCP tool timeout is noted

## Notes

- The quota figures follow the YouTube Connector: 100 uploads a day per project plus 10,000 units for the rest (thumbnail 50). The spec's "about six uploads a day" (1,600 units an upload) is out of date. The README links YouTube's quota page so the reader can check it.
- `post_media` returns at once and the upload runs inside yt-mcp, so Claude Code's MCP tool timeout only matters for the assistant's own `curl` PUT of the file, which isn't an MCP call.
- The connector guide's limits line said "yt-mcp waits rather than go over". It now says a post that would go over fails and names the reset (`shared/connector-limits.ts`, regenerated with `npm run docs`).
- Left for the owner: from the WSL2 devcontainer, check that `curl http://host.docker.internal:8787/api/setup` reaches the container on the host, then walk through the README to a first upload. Nobody has opened the dashboard pages in a browser yet; that includes the channel settings page and the new Posts pages.
