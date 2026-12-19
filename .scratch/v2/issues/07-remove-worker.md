# 07: Remove the Worker

**What to build:** yt-mcp no longer contains or needs anything from Cloudflare. wrangler, its config, the Worker entry, the Durable Object classes, the Cloudflare types, and the remaining test doubles and the `cloudflare:workers` test alias are removed (the local stand-in module for `workers-oauth-provider` stays). Configuration problems about bindings go; new ones name an unwritable data folder and a database that won't open or migrate. esbuild bundles the server and all its packages into one ESM file for Node 24, with the `cloudflare:workers` stand-in applied. `npm run check` runs the license header check, typecheck, tests, the vite build and the bundle. `npm run start` runs the bundle.

**Blocked by:** 04, 05, 06

**Status:** ready-for-agent

- [ ] No dependency, import, config file or script mentions wrangler, workerd, miniflare or Cloudflare Workers types; `@cloudflare/workers-oauth-provider` is the only Cloudflare package
- [ ] The bundled server starts with `node` alone, with no `node_modules` beside it, and serves setup, the dashboard and `/mcp`
- [ ] An unwritable data folder and a broken database each show as a configuration problem with what to do
- [ ] `npm run check` passes without wrangler

## Comments

- From 04: remove the dashboard's "automatic tries" text (always 0 now), and drop the unused `posts` columns `state`, `run_at` and `auto_retry_count` in a new migration (never edit a released one).
- From 02: drop the empty `ASSETS` binding and its check, the per-request migration check, and silence workers-oauth-provider's misleading `wrangler.jsonc` warning at start.
- From 06: housekeeping still runs the migration and configuration checks on every run; trim to what's still needed once the binding check is gone.
- From 05: the thumbnail wait reuses the upload's access token, so a login that expires during a long upload plus wait only gets a "thumbnail wasn't set" note. Fetch a fresh token (through the Connection's renewal) before `thumbnails.set`.
