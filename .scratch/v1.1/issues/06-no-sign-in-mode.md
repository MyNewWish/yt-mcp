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

**Status:** done

- [x] Setup offers Google, GitHub or no sign-in; with no sign-in, no emails are asked for
- [x] With no sign-in, every dashboard route and `/mcp` answer without a session or token, and `/mcp` sends no OAuth challenge
- [x] With a sign-in chosen, nothing changes from tickets 03–04
- [x] Settings switches between them; switching to no sign-in warns that anything that can reach the port (including an AI in a devcontainer) can use yt-mcp

## Notes

- The choice is the settings row `access_mode` (`"sign_in"` or `"open"`), read by `readAccessMode`. A missing row counts as `"sign_in"` when emails are allowed, otherwise as nothing chosen (null). `GET /api/setup` adds `accessMode`; `Settings` has `accessMode` too, and `Bootstrap.user` is null with no sign-in.
- `PUT /api/setup` takes `access`; left out it means `"sign_in"`, so the old body still works. `"open"` needs the code and the Google client but no emails, writes the row and closes setup at once. Emails or GitHub sent with `"open"` are still checked and saved.
- Open mode: `requireSession` lets every request in with a null email, so Activity has `via: "dashboard"` and no email. In `worker/index.ts`, `/mcp`, `/.well-known/*`, `/authorize` and `/oauth/token|register` are checked before the OAuth server: `/mcp` goes to the app, which serves `handleOpenMcp` (the client named by the User-Agent's first product, as v1 did), and the others answer 404. Every other path still goes through the OAuth server, so `/api/mcp-clients` keeps working. The Host allowlist and the configuration gate still apply. `/auth/:provider/start|callback` redirect to `/`. `/api/mcp-consent` answers 409 with no email (it can't be reached: there's no `/authorize`).
- `PATCH /api/settings { access }` records `accessMode` in `settings_update`. Switching to `"sign_in"` from open (or from nothing) needs at least one allowed email (sent with it or saved before) and a sign-in app (Google, once saved); otherwise 400. The own-email check applies only when signed in. Grants are left alone: a client approved before still works after switching back.
- Web: the setup page asks "How people get in" (sign-in or no sign-in, naming the risk) and hides the email and GitHub cards with no sign-in. Settings shows the mode: "Turn sign-in off" asks `window.confirm` with the risk (as other risky actions do); "Turn sign-in on" sends the email field with it, and the bootstrap reload that follows answers 401, so the sign-in page shows. With no sign-in the nav has no email or Sign out, and the MCP card hides the client list with a note.
- Tests: `worker/auth/open-access.test.ts` (20). `completeSetup` takes `access: "open"`; `callMcpTool` takes a null token; the posting harness calls tools without a token when the mode is open.
- A streamed `/mcp` answer writes its Activity entry while it is read, so a test must read the body before checking Activity.
