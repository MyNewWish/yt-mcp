# 02: A Node server that serves yt-mcp, without posting

**What to build:** `npm run dev` starts yt-mcp as a Node server: the existing Hono app on `@hono/node-server` at port 8787 (`PORT`), with its data in `DATA_DIR` (a local ignored folder in development, `/data` in Docker). Migrations run once at start. `ENCRYPTION_KEY` and `YT_MCP_SETUP` are read from the process environment, and the setup code is printed on start as before. The built dashboard is served as static files, with the single-page fallback, after the app's own paths (`/api`, `/auth`, `/media`, `/oauth`, `/authorize`, `/mcp`, `/.well-known`). `workers-oauth-provider` runs on Node with its `cloudflare:workers` import replaced by a small local module. SIGTERM closes the server and the database. vite's dev server passes the server's paths through. Setup, sign-in (Google, GitHub, none), the dashboard, MCP OAuth with consent, `list_channels`, `list_posted_media` and `create_media_upload` with its `PUT` all work on Node. Posting doesn't yet.

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] `npm run dev` serves the dashboard and API at http://localhost:8787 with data in a local folder, and prints the setup code
- [ ] Migrations run at start on a fresh data folder and are skipped when current
- [ ] Unknown paths serve the dashboard; the app's paths never fall through to it
- [ ] MCP OAuth works on Node: 401 with discovery metadata, registration, consent, token, revocation, `host.docker.internal` translated, OAuth paths 404 in no-sign-in mode
- [ ] Tests at seam 1 build the app the way the Node server does; the existing setup, sign-in, open-access and MCP tests pass through it
- [ ] Checked by hand: the setup page, no-sign-in setup and the dashboard load in a browser against `npm run dev`
- [ ] `npm run check` passes
