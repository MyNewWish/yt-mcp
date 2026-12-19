# 07: Remove the Worker

**What to build:** yt-mcp no longer contains or needs anything from Cloudflare. wrangler, its config, the Worker entry, the Durable Object classes, the Cloudflare types, and the remaining test doubles and the `cloudflare:workers` test alias are removed (the local stand-in module for `workers-oauth-provider` stays). Configuration problems about bindings go; new ones name an unwritable data folder and a database that won't open or migrate. esbuild bundles the server and all its packages into one ESM file for Node 24, with the `cloudflare:workers` stand-in applied. `npm run check` runs the license header check, typecheck, tests, the vite build and the bundle. `npm run start` runs the bundle.

**Blocked by:** 04, 05, 06

**Status:** ready-for-agent

- [x] No dependency, import, config file or script mentions wrangler, workerd, miniflare or Cloudflare Workers types; `@cloudflare/workers-oauth-provider` is the only Cloudflare package
- [x] The bundled server starts with `node` alone, with no `node_modules` beside it, and serves setup, the dashboard and `/mcp`
- [x] An unwritable data folder and a broken database each show as a configuration problem with what to do
- [x] `npm run check` passes without wrangler

## Comments

- From 04: remove the dashboard's "automatic tries" text (always 0 now), and drop the unused `posts` columns `state`, `run_at` and `auto_retry_count` in a new migration (never edit a released one).
- From 02: drop the empty `ASSETS` binding and its check, the per-request migration check, and silence workers-oauth-provider's misleading `wrangler.jsonc` warning at start.
- From 06: housekeeping still runs the migration and configuration checks on every run; trim to what's still needed once the binding check is gone.
- From 05: the thumbnail wait reuses the upload's access token, so a login that expires during a long upload plus wait only gets a "thumbnail wasn't set" note. Fetch a fresh token (through the Connection's renewal) before `thumbnails.set`.

- Done (07): wrangler and `@cloudflare/workers-types` uninstalled, `esbuild` added as a direct devDependency (same 0.28.2 vite already had). `wrangler.jsonc`, `scripts/runtime-config.mjs`, `.dev.vars.example` and the `_headers` file (and its vite plugin) are gone. The one exception left is the old `Dockerfile`, which still runs wrangler: ticket 08 replaces it.
- **Bundle and layout, for 08:** `npm run build` (dashboard → `dist/`) then `npm run bundle` (`scripts/bundle.mjs` → `build/server.mjs`, one ESM file, about 3.0 MB, legal comments at its end). The server serves `../dist` relative to its own file, so copy both side by side: `/app/build/server.mjs` and `/app/dist/`. Start command: `node /app/build/server.mjs` (in the repo, `npm run start`). `PORT` (8787), `DATA_DIR` (`/data`), `HOST` (`0.0.0.0`), `ENCRYPTION_KEY`, `YT_MCP_SETUP` come from the environment. Migrations are inside the bundle; nothing else is needed.
- Checked by hand: the bundle and `dist/` copied to a scratch folder with no `node_modules`, run with `node` on :8823 under `timeout`: setup code logged, the dashboard served, no-sign-in setup with the logged code, `/mcp` `initialize` and `list_channels` answered, SIGTERM stopped it and folded the WAL back. With a data folder under a plain file, `/api/setup` names `data_folder_unwritable`. Only checked on the dev container's Node 26: 08 should check whether Node 24 prints the `node:sqlite` experimental warning (spec: silence it only if so).
- New configuration problems: `openEnv(dataDir, vars)` in `worker/node/node-app.ts` opens the data folder at start (writes and removes a probe file, opens and migrates `yt-mcp.db`). On failure the Env has no storage and `DATA_FOLDER_PROBLEM` (`data_folder_unwritable` / `database_unusable`, named by path), which the setup page shows as blocking and housekeeping logs every run. `binding_missing` and the binding check are gone. The unwritable fix names uid 65532 (distroless `nonroot`): 08 must keep that user or change the text in `describeDataFolderProblem`.
- Per-request work removed: migrations, the key and `YT_MCP_SETUP` happen only in `prepareDataFolder` at start (the `/mcp` handler and housekeeping no longer migrate). `reopenSetupIfAsked` lost its module flag; tests restart with `prepareDataFolder`. `fetchApp` in tests runs `prepareDataFolder` before its first request, as the server does. The per-request migration tests in `worker/index.test.ts` went (`node-app.test.ts` covers migrations at start).
- Thumbnail token: `ConnectorContext.readAccessToken?()` (set for a Post's upload) returns the access token, renewing through the Connection when due; YouTube's processing checks and `thumbnails.set` each use it. It rereads the Channel only when due, so the usual wait adds no database work.
- 04's leftovers: migration `0002_drop_step_columns.sql` drops `posts.state`, `run_at`, `auto_retry_count` (and the `posts_due` index); `PostDetail.autoRetryCount` and the "automatic tries" text are gone.
- 02's leftovers: `ASSETS` is gone; `clientIdMetadataDocumentEnabled` dropped (discovery already said unsupported); `worker/node/quiet-warnings.ts`, imported first by `server.ts`, drops only the library's CIMD/`wrangler.jsonc` warning. D1's 100-parameter cap is gone from `TestDatabase`.
- Kept: vitest's `cloudflare:workers` alias, now pointing at the stand-in `worker/node/cloudflare-workers.ts` (which also defines `ExecutionContext`). Vitest needs it to load workers-oauth-provider; there's no test double left behind it.
- For 09 (docs): README/CLAUDE.md still mention `wrangler dev`, `.dev.vars` and the Worker seam wording (CLAUDE.md lines on seams, migrations and "runs only locally"); only CLAUDE.md's `npm run check` line was updated here. The `worker/` folder name stayed.
- Open: Activity's IP is read from the `cf-connecting-ip` header and the country from `request.cf`, which `wrangler dev` used to set. On Node, nothing sets them: country is always empty and a client could send its own `cf-connecting-ip`. Inside Docker the socket address would only be the bridge gateway anyway. Decide later whether to record the socket address or drop the IP column.

