# 02: First-run setup behind a code from the log

Spec: `../spec.md` (stories 4–11; "Setup code", "Setup form").

**What to build:** while setup is open, a one-time code kept hashed in settings and printed to the log. The setup page asks for it, then saves the Google OAuth client (as the YouTube Connector App), the allowed emails and, optionally, a GitHub OAuth client. It shows the redirect URIs to add. Wrong codes are limited. Setup closes at the first successful sign-in (ticket 03 closes it; until then this ticket's tests close it directly). `YT_MCP_SETUP=1` reopens it with a new code.

**Blocked by:** 01

**Status:** done

- [x] The first request with setup open logs a code; the setup routes refuse a missing or wrong code
- [x] More than 10 wrong codes in an hour are refused even if right
- [x] Saving setup stores the YouTube Connector App, the allowed emails and the GitHub client
- [x] `YT_MCP_SETUP=1` reopens setup with a new code and keeps all data

## Notes

- The code is kept in plain text in the settings table, so it can be printed again each time the setup page loads (`yt-mcp setup code: XXXXXXXX`). The table lives in the same volume as everything else. The code is compared by hash, uppercased, and is never in an API answer.
- `GET /api/setup` adds `setup { isOpen, redirectUris }` and `signInProviders`. The allowed emails are never shown before sign-in.
- `POST /api/setup/check` checks a code; `PUT /api/setup` saves. Both answer 409 once setup is closed, 403 for a wrong code, and 429 after 10 wrong codes in an hour. `parseSignInSetup` and `saveSignInSetup` are shared with Settings (ticket 03).
- `YT_MCP_SETUP` is an empty `vars` entry like `ENCRYPTION_KEY`. It reopens setup once per start, held by a module flag, so keep it set only for the start that needs it.
- `closeSetup` exists; ticket 03 calls it at the first sign-in.
