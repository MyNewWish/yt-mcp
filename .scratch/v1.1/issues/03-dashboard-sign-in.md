# 03: Dashboard sign-in with Google or GitHub

Spec: `../spec.md` (stories 12–14, 19; "Sign-in", "Routes").

**What to build:** restore Fanout's sign-in (sessions, `/auth/*`, sign-in page, sign-out) with the clients from the database and the allowlist from settings. Every `/api/*` route needs a session except the setup state, setup routes, sign-in providers and `/auth/*`. The first successful sign-in closes setup. Settings edits the allowed emails and the GitHub client.

**Blocked by:** 02

**Status:** done

- [x] An allowed email signs in with Google, and with GitHub when it's set up; another email is refused
- [x] Without a session every dashboard route answers 401; sessions expire after 30 days; sign-out ends one
- [x] Removing an email from the allowlist ends its session
- [x] The first sign-in closes setup

## Notes

- Restored from Fanout (cea8926) as `worker/auth/sessions.ts`, `sign-in-apps.ts` (was `sign-in-providers.ts`) and `sign-in-routes.ts` (was `routes.ts`). The Google client is read from the YouTube Connector App, GitHub's from `readGitHubClient`, the allowlist from `readAllowedEmails`, checked on every request. `allowlist.ts` isn't restored: `GET /api/setup` already lists the sign-in choices.
- Cookie `yt_mcp_session`: HttpOnly, SameSite=Lax, 30 days. On an https origin it is Secure with the `__Host-` prefix; on http (localhost, host.docker.internal) it is neither.
- Sign-out is `POST /auth/sign-out` (Fanout's was `/api/session/sign-out`), same-origin only. There's no `GET /api/session`: the dashboard shows the sign-in page when `/api/bootstrap` answers 401. Bootstrap carries `user.email` again.
- Only the `/api/*` routes mounted after `requireSession` need a session; so an unknown `/api/...` path answers 401, not 404. `/api/setup*`, `/auth/*`, `/media/*` and `/oauth/*` don't. The YouTube connect callback records the session's email when the cookie is there.
- The callback closes setup on the first successful sign-in. A refused sign-in leaves it open. While setup is open the dashboard shows the setup page except at `/sign-in`, and says to sign in when setup was already saved.
- Activity gets an `email` column (in `0001_initial.sql`, unreleased) and `ActivitySource.email`. Dashboard entries carry the signed-in email; MCP entries have null until ticket 04. New actions: `sign_in`, `sign_in_refused` (only for allowed emails), `sign_out`.
- Settings: `allowedEmails` and `githubClientId` (never the secret) are added to `Settings`. `PATCH /api/settings` takes `allowedEmails` and `github` (object or null) through `parseSignInSetup`/`saveSignInSetup`, and answers 409 when the list leaves out the caller's own email. It records `settings_update` with the changed names (`allowedEmails`, `githubApp`).
- Upkeep deletes expired sessions.
- Tests: `createDashboardCaller` gets its session from `createOwnerCookie`, which writes the session row and adds `owner@example.com` to the allowlist. It doesn't go through Google or GitHub: a real sign-in would close setup (breaking the setup tests), and Google's token endpoint is shared with the fake YouTube, whose sign-in counter tests read. That session never expires, so tests that move the clock months ahead keep working. The real flow is in `worker/auth/sign-in.test.ts`, with `worker/testing/sign-in.ts` (`completeSetup`, `signIn`). `channels.test.ts`, `activity.test.ts` and `index.test.ts` build requests by hand, so they got the cookie, or ask `/api/setup` where they only needed a working route.
