# v1.1: No key files; sign in with Google or GitHub

**Status:** ready-for-agent

## Problem Statement

Starting yt-mcp means making two keys by hand and keeping them in a `keys.env` file. Connecting Claude Code means copying `MCP_KEY` into its config, where the assistant can read it. The dashboard has no sign-in, and it answers requests addressed to `host.docker.internal` (so that MCP works from a devcontainer). So anything running in the devcontainer, Claude included, can call the dashboard's API: change Channel settings, delete Posts, remove Connections.

## Solution

`docker compose up` with no keys. On the first start yt-mcp makes its own encryption key and keeps it in the data volume. The first visit to the dashboard opens a setup page guarded by a one-time setup code that only the container's log shows. There the owner enters the Google OAuth client (the same one YouTube uploads use) and the emails allowed to sign in, and optionally a GitHub OAuth app. From then on the dashboard and `/mcp` both need sign-in with Google or GitHub as an allowed email. MCP clients connect through OAuth (Claude Code opens a browser), and there is no static MCP key.

## User Stories

1. As the owner, I want `docker compose up` to work without making or storing any key, so that setup is one command.
2. As the owner, I want yt-mcp to make its encryption key on first start and keep it in the data volume, so that my saved logins stay encrypted without my handling a key.
3. As the owner, I want an `ENCRYPTION_KEY` environment variable to still win when set, so that I can keep the key outside the volume if I choose.
4. As the owner, I want the first dashboard visit to open a setup page, so that I know what to do first.
5. As the owner, I want the setup page to ask for a one-time code printed only in the container's log, so that a process that can reach the port but can't read Docker's logs (an AI in my devcontainer) can't take over setup.
6. As the owner, I want to enter my Google OAuth client once on the setup page, and have it serve both dashboard sign-in and YouTube uploads, so that I set up one Google Cloud client, not two.
7. As the owner, I want the setup page to tell me the redirect URIs to add to the Google client, so that sign-in and YouTube both work the first time.
8. As the owner, I want to list the emails allowed to sign in, so that only I (and whoever I add) can use yt-mcp.
9. As the owner, I want to add a GitHub OAuth app, optionally, so that I can sign in with GitHub too.
10. As the owner, I want the setup code to stop working once someone has signed in, so that it can't be reused.
11. As the owner, I want a way back in if I locked myself out (wrong email, deleted Google client), so that I don't have to delete my data: restarting the container with `YT_MCP_SETUP=1` reopens setup with a new code.
12. As the owner, I want every dashboard page and API route to need a signed-in allowed email, so that nothing on my machine can change yt-mcp without me.
13. As the owner, I want to sign out, and sessions to expire after 30 days, so that a forgotten browser doesn't stay signed in forever.
14. As the owner, I want to change the allowed emails and the GitHub app in Settings, so that I don't need the setup code again.
15. As the AI client, I want `/mcp` to answer 401 with OAuth discovery metadata, so that Claude Code starts its browser sign-in on its own.
16. As the owner, I want Claude Code's browser sign-in to show which app is asking and let me approve or refuse it, so that I decide who posts to my channels.
17. As the owner, I want to see approved MCP clients in Settings and revoke one, so that I can cut off an assistant.
18. As the owner, I want Activity entries made through MCP to name the client and my email, so that I know who did what.
19. As the owner, I want a revoked email (removed from the allowlist) to lose its dashboard session and its MCP access, so that removing someone takes effect at once.
20. As the owner, I want the README to show the new start, with no keys file and no MCP key, so that I can follow it from scratch.

## Implementation Decisions

- **Encryption key.** `ENCRYPTION_KEY` becomes optional (`secrets.required` drops it; it stays readable from the environment). When it's absent, the Worker reads a key kept in the settings table, and makes and stores one (32 random bytes, base64) if there is none. Every entry point (fetch, each Durable Object, maintenance) resolves the key before use, so the code that encrypts keeps reading one key. The key check and key-mismatch handling stay. A key in the environment that differs from the data's still counts as a mismatch.
- **MCP key.** `MCP_KEY` and its bearer check are removed, with its configuration problems.
- **Setup code.** While setup is open, a random code (8 characters, unambiguous alphabet) is kept hashed in settings and printed to the log every time it's made, and when the setup page asks for it. It is made on the first request that finds setup open. Setup is open until the first successful sign-in. Starting with `YT_MCP_SETUP=1` in the environment reopens it with a new code, keeping all data.
- **Setup form.** Guarded by the code (sent with each setup request; wrong codes limited to 10 per hour). It saves the Google client as the YouTube Connector App (the existing encrypted store), the allowed emails (settings), and optionally a GitHub client (encrypted in settings). It shows the redirect URIs: `<origin>/oauth/youtube/callback` and `<origin>/auth/google/callback` (and `/auth/github/callback`).
- **Sign-in.** Fanout's sign-in comes back (sessions table, `/auth/*` routes, sign-in page), with two changes: the Google and GitHub clients come from the database, not env vars, and the allowlist from settings, not `ALLOWED_EMAILS`. The Google sign-in asks only for `openid email`. The session cookie is HttpOnly, SameSite=Lax, and Secure with the `__Host-` prefix when the origin is HTTPS; plain on `http://localhost`.
- **Routes.** Everything under `/api/*` needs a session, except the setup state and setup routes, sign-in providers and `/auth/*`. Static files stay public (they hold no data). The upload and media links stay signed links.
- **MCP OAuth.** Fanout's OAuth server comes back: `@cloudflare/workers-oauth-provider` with a local KV namespace `OAUTH_KV`, `/authorize`, the consent page, and `/api/mcp-clients` to list and revoke. The issuer is the origin the request arrived at (`localhost` or `host.docker.internal`), as in Fanout. Grants carry the approving email; the MCP handler checks it is still allowed.
- **Host allowlist.** Kept: only `localhost`, `127.0.0.1`, `[::1]` and `host.docker.internal`.
- **Docker.** `compose.yaml` passes no keys. The README drops `keys.env` and `MCP_KEY`.

## Testing Decisions

- Through the Worker boundary only, with the fakes in `worker/testing/` (restoring Fanout's fake KV and sign-in helper).
- Setup: the code is required, a wrong code is refused and limited, setup closes after the first sign-in, `YT_MCP_SETUP=1` reopens it, and the saved Google client becomes the YouTube Connector App.
- Encryption key: made once and reused across restarts (a new Worker over the same database), with the environment's key winning, and a mismatch still reported.
- Sign-in: allowed and refused emails, session expiry, sign-out, and every dashboard route answering 401 without a session.
- MCP: 401 with discovery metadata, the full OAuth flow with consent, tools working with the token, revocation, and a removed email losing access.
- Prior art: Fanout's `worker/auth/sign-in.test.ts` and `worker/mcp/mcp.test.ts` (OAuth flow).

## Out of Scope

- Passkeys, passwords, or any sign-in other than Google and GitHub.
- Several users with different rights: every allowed email is an owner.
- Moving the encryption key out of the volume by default.

## Further Notes

- The key in the volume protects a copied database, not someone holding the whole volume. That is the same boundary as before, since nothing in the devcontainer can reach the volume.
- Check early that Claude Code's OAuth callback (a localhost port inside the devcontainer) completes when the browser runs on the host.

## Update 2026-12-19: no sign-in as a choice

The owner chooses at setup how people get in: Google, GitHub, or no sign-in. With no sign-in the dashboard and `/mcp` (HTTP only, no token) are open to anything that can reach the port. That is the v1 behaviour, without the MCP key. See ticket 06.
