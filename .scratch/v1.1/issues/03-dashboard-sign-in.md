# 03: Dashboard sign-in with Google or GitHub

Spec: `../spec.md` (stories 12–14, 19; "Sign-in", "Routes").

**What to build:** restore Fanout's sign-in (sessions, `/auth/*`, sign-in page, sign-out) with the clients from the database and the allowlist from settings. Every `/api/*` route needs a session except the setup state, setup routes, sign-in providers and `/auth/*`. The first successful sign-in closes setup. Settings edits the allowed emails and the GitHub client.

**Blocked by:** 02

**Status:** ready-for-agent

- [ ] An allowed email signs in with Google, and with GitHub when it's set up; another email is refused
- [ ] Without a session every dashboard route answers 401; sessions expire after 30 days; sign-out ends one
- [ ] Removing an email from the allowlist ends its session
- [ ] The first sign-in closes setup
