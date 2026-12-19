# 02: A Node server that serves yt-mcp, without posting

**What to build:** `npm run dev` starts yt-mcp as a Node server: the existing Hono app on `@hono/node-server` at port 8787 (`PORT`), with its data in `DATA_DIR` (a local ignored folder in development, `/data` in Docker). Migrations run once at start. `ENCRYPTION_KEY` and `YT_MCP_SETUP` are read from the process environment, and the setup code is printed on start as before. The built dashboard is served as static files, with the single-page fallback, after the app's own paths (`/api`, `/auth`, `/media`, `/oauth`, `/authorize`, `/mcp`, `/.well-known`). `workers-oauth-provider` runs on Node with its `cloudflare:workers` import replaced by a small local module. SIGTERM closes the server and the database. vite's dev server passes the server's paths through. Setup, sign-in (Google, GitHub, none), the dashboard, MCP OAuth with consent, `list_channels`, `list_posted_media` and `create_media_upload` with its `PUT` all work on Node. Posting doesn't yet.

**Blocked by:** 01

**Status:** ready-for-agent

- [x] `npm run dev` serves the dashboard and API at http://localhost:8787 with data in a local folder, and prints the setup code
- [x] Migrations run at start on a fresh data folder and are skipped when current
- [x] Unknown paths serve the dashboard; the app's paths never fall through to it
- [x] MCP OAuth works on Node: 401 with discovery metadata, registration, consent, token, revocation, `host.docker.internal` translated, OAuth paths 404 in no-sign-in mode
- [x] Tests at seam 1 build the app the way the Node server does; the existing setup, sign-in, open-access and MCP tests pass through it
- [x] Checked by hand: the setup page, no-sign-in setup and the dashboard load in a browser against `npm run dev`
- [x] `npm run check` passes

## Comments

- The server is `worker/server.ts`; `npm run dev` builds the dashboard and runs it with `tsx watch` on `DATA_DIR=.data` (ignored) and `HOST=localhost`. `HOST` defaults to `0.0.0.0` (every interface, as Docker needs); dev binds localhost so the LAN can't reach it, as `wrangler dev` didn't. `npm run dev:web` runs vite, which passes the server's paths to :8787.
- `worker/node/node-app.ts`: `createNodeApp(env, staticDir)` sends the app's paths (and any request to a host that isn't this machine) to the Worker's fetch with a fresh ExecutionContext per request (the OAuth server writes the grant into `ctx.props`), and serves `dist/` with the security headers and the index.html fallback otherwise. `prepareDataFolder` runs at start: migrations, the key, `YT_MCP_SETUP`, and prints the setup code while setup is open. The per-request migration check in `worker/index.ts` stays until ticket 07; it's a cached no-op after start.
- `dist/` is found relative to `worker/server.ts` (`../dist`). Ticket 07's bundle must keep that relation or change it.
- `worker/node/module-hooks.ts` (loaded with `--import`) resolves `cloudflare:workers` to `worker/node/cloudflare-workers.ts` (moved from `worker/testing/`; vitest's alias points there too) and loads `.sql` as text. The esbuild bundle of ticket 07 does both at bundle time instead.
- Tests: `fetchApp(request, env)` in `worker/testing/fake-env.ts` builds the app with `createNodeApp` (one per Env, over a stand-in `dist`) and every test that called `worker.fetch` now goes through it; `createFakeContext` is gone.
- The Durable Objects on Node are the test double `FakeDurableObjectNamespace` (marked `shortcut:` in `worker/server.ts`): it keeps the binding check passing and lets Connection renewals run, but never fires alarms, so nothing posts and no upkeep runs. Tickets 04 and 06 remove it. `ASSETS` is an empty object for the binding check until 07.
- CIMD: workers-oauth-provider supports Client ID Metadata Documents only with Cloudflare's `global_fetch_strictly_public` (fetches limited to the public internet). On Node that flag is absent, so discovery says `client_id_metadata_document_supported: false` and clients use dynamic registration, as tests already do. The library logs a warning at start about `wrangler.jsonc`; left as is (faking the flag would allow fetches to private addresses). Ticket 07 may drop `clientIdMetadataDocumentEnabled` to make that explicit; the warning stays either way.
- SIGTERM and SIGINT close the server, then the database (the WAL files are folded back), then exit.
- Checked by hand on :8811: setup page, no-sign-in setup, the Channels page, `/mcp` `list_channels` in open mode, OAuth discovery 404 in open mode, and SIGTERM.
