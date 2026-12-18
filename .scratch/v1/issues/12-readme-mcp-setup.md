# 12: README: run it and connect the MCP

Spec: `../spec.md` (Solution, "Further Notes").

**What to build:** a README covering: what yt-mcp is; running it with Docker (volume, keys, 127.0.0.1 ports); the Google Cloud Connector App setup and the API audit note (unaudited projects upload as private); connecting Channels and Field settings; adding the MCP to Claude Code in a devcontainer at `http://host.docker.internal:<port>/mcp` with the bearer key; why the devcontainer must not get the Docker socket or the volume; quota (about six uploads a day per Google Cloud project, current unit cost checked).

**Blocked by:** 11

**Status:** ready-for-agent

- [ ] A reader with only Docker and a Google Cloud project can follow it to a first upload
- [ ] Human check: `host.docker.internal` reaches the 127.0.0.1-bound port from the WSL2 devcontainer, and Claude Code's MCP tool timeout is noted
