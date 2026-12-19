# 03: Google sign-in through google-auth-library and @googleapis/youtube

**What to build:** Every Google call except the upload goes through Google's official libraries. `google-auth-library`'s OAuth2 client handles connecting a Google account (consent link, code for tokens), refreshing a Connection's token with its stored refresh token, and the dashboard's Google sign-in. `@googleapis/youtube` (not `googleapis`) lists the Channels a Connection manages. Tokens stay encrypted as today. The fake Google servers in tests keep working, plugged into the libraries' fetch or transporter; prove this first.

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] Connecting a Google account lists its Channels, deduplicated across Connections as in v1
- [ ] A Connection whose access token is due is refreshed through the library; a refused refresh marks it needs-reconnect as in v1
- [ ] Dashboard sign-in with Google works through the library; GitHub sign-in is unchanged
- [ ] No hand-written Google OAuth or channel-listing HTTP calls remain
- [ ] Tests drive the libraries against the fake Google servers, with no network access
- [ ] `npm run check` passes
