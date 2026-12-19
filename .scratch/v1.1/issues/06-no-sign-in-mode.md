# 06: Choose how people get in: Google, GitHub or no sign-in

Spec: `../spec.md` ("Sign-in", "MCP OAuth"); owner decision of 2026-12-19: "auth support no auth to access the system. there is github or google or no auth. we only support http mcp".

**What to build:** the setup page (and Settings) offers three ways in: sign in with Google, sign in with GitHub (either or both), or **no sign-in**.
- **No sign-in:** the dashboard opens without signing in. `/mcp` answers without a token over HTTP, so `claude mcp add --transport http yt-mcp http://host.docker.internal:8787/mcp` needs no header and no browser step. No OAuth discovery is offered, so clients don't start a sign-in.
- **With Google or GitHub:** as tickets 03 and 04 built it.
- **Setup:**
  - The setup code is still required for first-run setup, so whoever can only reach the port can't choose.
  - The Google client is still asked for: YouTube uploads need it.
  - Allowed emails are asked for only when a sign-in is chosen.
- **Settings:**
  - It shows the current choice. Switching to no sign-in asks for confirmation that names the risk.
  - Switching from no sign-in to a sign-in needs at least one allowed email and a working provider, and the person switching signs in right after.
- **Activity** records the dashboard and MCP client without an email when there is no sign-in.
- **MCP stays HTTP only** (Streamable HTTP at `/mcp`); no stdio transport.

**Blocked by:** 04

**Status:** ready-for-agent

- [ ] Setup offers Google, GitHub or no sign-in; with no sign-in, no emails are asked for
- [ ] With no sign-in, every dashboard route and `/mcp` answer without a session or token, and `/mcp` sends no OAuth challenge
- [ ] With a sign-in chosen, nothing changes from tickets 03–04
- [ ] Settings switches between them; switching to no sign-in warns that anything that can reach the port (including an AI in a devcontainer) can use yt-mcp
