# 02: First-run setup behind a code from the log

Spec: `../spec.md` (stories 4–11; "Setup code", "Setup form").

**What to build:** while setup is open, a one-time code kept hashed in settings and printed to the log. The setup page asks for it, then saves the Google OAuth client (as the YouTube Connector App), the allowed emails and, optionally, a GitHub OAuth client. It shows the redirect URIs to add. Wrong codes are limited. Setup closes at the first successful sign-in (ticket 03 closes it; until then this ticket's tests close it directly). `YT_MCP_SETUP=1` reopens it with a new code.

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] The first request with setup open logs a code; the setup routes refuse a missing or wrong code
- [ ] More than 10 wrong codes in an hour are refused even if right
- [ ] Saving setup stores the YouTube Connector App, the allowed emails and the GitHub client
- [ ] `YT_MCP_SETUP=1` reopens setup with a new code and keeps all data
