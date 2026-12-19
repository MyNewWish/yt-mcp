// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * The Node server: yt-mcp's app and the built dashboard on PORT (8787), with its data in DATA_DIR
 * (`/data` in Docker): the database `yt-mcp.db` and the `media` folder. Start it with
 * `--import ./worker/node/module-hooks.ts` (see `npm run dev`).
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import type { Env } from "./env";
import { MaintenanceObject } from "./maintenance/maintenance-object";
import { createNodeApp, prepareDataFolder } from "./node/node-app";
import { ConnectionObject } from "./scheduler/connection-object";
import { runUpload } from "./scheduler/run-post";
import { UploadQueue } from "./scheduler/upload-queue";
import { MediaFolder } from "./storage/media-folder";
import { SqliteDatabase } from "./storage/sqlite-database";
import { SqliteKV } from "./storage/sqlite-kv";
// shortcut: the test double stands in for the Connection and maintenance Durable Objects and never fires their alarms, so no upkeep runs; ticket 06 replaces them.
import { FakeDurableObjectNamespace } from "./testing/fake-durable-objects";

const port = Number(process.env.PORT || 8787);
// Every interface, as Docker's published port needs; `npm run dev` sets HOST=localhost.
const hostname = process.env.HOST || "0.0.0.0";
const dataDir = process.env.DATA_DIR || "/data";
const staticDir = fileURLToPath(new URL("../dist", import.meta.url).href);

mkdirSync(dataDir, { recursive: true });
const db = new SqliteDatabase(join(dataDir, "yt-mcp.db"));
const env = {
  DB: db,
  MEDIA: new MediaFolder(join(dataDir, "media")),
  OAUTH_KV: new SqliteKV(db.sqlite),
  UPLOADS: new UploadQueue((postId) => runUpload(env, postId)),
  CONNECTION: new FakeDurableObjectNamespace((state) => new ConnectionObject(state, env)),
  MAINTENANCE: new FakeDurableObjectNamespace((state) => new MaintenanceObject(state, env)),
  // The dashboard is served by the Node app, not a binding; set so the binding check passes until ticket 07.
  ASSETS: {},
  ENCRYPTION_KEY: process.env.ENCRYPTION_KEY ?? "",
  YT_MCP_SETUP: process.env.YT_MCP_SETUP,
} as unknown as Env;

await prepareDataFolder(env, `http://localhost:${port}`);
const server = serve({ fetch: createNodeApp(env, staticDir).fetch, port, hostname }, () => console.log(`yt-mcp listening on http://localhost:${port}`));

/** Stops taking requests, then closes the database. Running work isn't waited for. */
function stop(): void {
  server.close(() => {
    db.close();
    process.exit(0);
  });
}
process.once("SIGTERM", stop);
process.once("SIGINT", stop);
