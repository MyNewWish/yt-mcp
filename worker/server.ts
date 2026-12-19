// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * The Node server: yt-mcp's app and the built dashboard on PORT (8787), with its data in DATA_DIR
 * (`/data` in Docker). The dashboard is the `dist` folder beside this file's folder: `../dist` from
 * `worker/server.ts` in development, and from the bundle's `server/` folder (see scripts/bundle.mjs).
 * In development start it with `--import ./worker/node/module-hooks.ts` (see `npm run dev`).
 */
import "./node/quiet-warnings";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { startHousekeeping } from "./maintenance/housekeeping";
import { createNodeApp, openEnv, prepareDataFolder } from "./node/node-app";

const port = Number(process.env.PORT || 8787);
// Every interface, as Docker's published port needs; `npm run dev` sets HOST=localhost.
const hostname = process.env.HOST || "0.0.0.0";
const staticDir = fileURLToPath(new URL("../dist", import.meta.url).href);

const env = await openEnv(process.env.DATA_DIR || "/data", process.env);
await prepareDataFolder(env, `http://localhost:${port}`);
const housekeeping = startHousekeeping(env);
const server = serve({ fetch: createNodeApp(env, staticDir).fetch, port, hostname }, () => console.log(`yt-mcp listening on http://localhost:${port}`));

/** Stops taking requests, then closes the database. Running work isn't waited for. */
function stop(): void {
  clearInterval(housekeeping);
  server.close(() => {
    env.DB?.close();
    process.exit(0);
  });
}
process.once("SIGTERM", stop);
process.once("SIGINT", stop);
