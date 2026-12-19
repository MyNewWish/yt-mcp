# 03: Google sign-in through google-auth-library and @googleapis/youtube

**What to build:** Every Google call except the upload goes through Google's official libraries. `google-auth-library`'s OAuth2 client handles connecting a Google account (consent link, code for tokens), refreshing a Connection's token with its stored refresh token, and the dashboard's Google sign-in. `@googleapis/youtube` (not `googleapis`) lists the Channels a Connection manages. Tokens stay encrypted as today. The fake Google servers in tests keep working, plugged into the libraries' fetch or transporter; prove this first.

**Blocked by:** 01

**Status:** ready-for-agent

- [x] Connecting a Google account lists its Channels, deduplicated across Connections as in v1
- [x] A Connection whose access token is due is refreshed through the library; a refused refresh marks it needs-reconnect as in v1
- [x] Dashboard sign-in with Google works through the library; GitHub sign-in is unchanged
- [x] No hand-written Google OAuth or channel-listing HTTP calls remain
- [x] Tests drive the libraries against the fake Google servers, with no network access
- [x] `npm run check` passes

## Comments

- Wiring: `worker/connectors/youtube/google-client.ts` has `createGoogleClient({ clientId, clientSecret, redirectUri?, fetch })`, an `OAuth2Client` with `transporterOptions: { fetchImplementation, retryConfig: { retry: 0 } }`. Every library call, including `@googleapis/youtube` calls made with that client as `auth`, goes through the given fetch, so the existing fake network works unchanged. Retries are off: googleapis-common and the token calls retry by default, which would repeat uploads and slow the 503 tests.
- For 04/05: in `youtube.ts`, `openYouTube(ctx.fetch, ctx.app, ctx.channel.tokens.accessToken)` returns a `youtube_v3.Youtube` (call `.videos.insert` / `.thumbnails.set` on it), and `callLibrary(what, () => ...)` turns a thrown `GaxiosError` into the v1 `ConnectorError` mapping (`toConnectorError`). The client gets only the access token, on purpose: with the refresh token it would renew a login by itself and the new tokens would never be saved.
- `@googleapis/youtube` calls `https://youtube.googleapis.com/youtube/v3`, not `www.googleapis.com`. The fake's channel list moved there (`YOUTUBE_LIBRARY_API`); the processing check and thumbnail routes are still on `www.googleapis.com` until 04/05 move them to the library.
- Dashboard Google sign-in: the consent link (`generateAuthUrl`), the code exchange (`getToken`) and the userinfo call (`client.request`) go through the library. Sign-in apps now build their own consent link (`buildAuthorizeUrl`); GitHub's is the same link as before.
- The Worker dry-run still bundles with both libraries (about 2.5 MB). Whether they run on workerd wasn't checked; v2 runs on Node.
