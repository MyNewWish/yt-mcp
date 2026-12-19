// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * yt-mcp as the Node server runs it: the app answers its own paths, and every other path is a file of
 * the built dashboard, or the dashboard's index.html so its client-side routes load.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Server } from "node:http";
import { serve } from "@hono/node-server";
import { getConnInfo } from "@hono/node-server/conninfo";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { isSetupOpen, logSetupCode, reopenSetupIfAsked } from "../auth/setup-store";
import { describeDataFolderProblem } from "../config/configuration-checks";
import { ensureEncryptionKey } from "../config/encryption-key";
import { ensureMigrated } from "../db/migrate";
import { handleAppRequest } from "../index";
import type { Env } from "../env";
import { isLocalRequest } from "../http/local-host";
import { setRemoteAddress } from "../http/remote-address";
import { addSecurityHeaders } from "../http/security-headers";
import { failInterruptedPosts, runUpload } from "../scheduler/run-post";
import { UploadQueue } from "../scheduler/upload-queue";
import { MediaFolder } from "../storage/media-folder";
import { SqliteDatabase } from "../storage/sqlite-database";
import { SqliteKV } from "../storage/sqlite-kv";
import type { ExecutionContext } from "./cloudflare-workers";

/** The paths the app answers before any static file. */
const APP_PATHS = /^\/((api|auth|media|oauth|mcp|\.well-known)(\/|$)|authorize$)/;

/**
 * The Env the server runs on, with its data in `dataDir`: the database `yt-mcp.db` (migrated) and the
 * `media` folder. When the folder can't be written or the database won't open or migrate, the Env has
 * no storage and DATA_FOLDER_PROBLEM says why, so the setup page can name it.
 */
export async function openEnv(dataDir: string, vars: { ENCRYPTION_KEY?: string; YT_MCP_SETUP?: string }): Promise<Env> {
  const env = { ENCRYPTION_KEY: vars.ENCRYPTION_KEY ?? "", YT_MCP_SETUP: vars.YT_MCP_SETUP } as Env;
  env.UPLOADS = new UploadQueue((postId) => runUpload(env, postId));
  try {
    mkdirSync(dataDir, { recursive: true });
    // Written and removed: an existing read-only folder passes mkdir.
    const probe = join(dataDir, `.write-check-${randomUUID()}`);
    writeFileSync(probe, "");
    rmSync(probe);
    env.MEDIA = new MediaFolder(join(dataDir, "media"));
  } catch (error) {
    console.error(error);
    env.DATA_FOLDER_PROBLEM = describeDataFolderProblem("data_folder_unwritable", dataDir);
    return env;
  }
  const path = join(dataDir, "yt-mcp.db");
  let db: SqliteDatabase | undefined;
  try {
    db = new SqliteDatabase(path);
    await ensureMigrated(db);
  } catch (error) {
    console.error(error);
    db?.close();
    env.DATA_FOLDER_PROBLEM = describeDataFolderProblem("database_unusable", path);
    return env;
  }
  env.DB = db;
  env.OAUTH_KV = new SqliteKV(db.sqlite);
  return env;
}

/**
 * Gets a data folder ready before the first request: migrations, the key, Posts a restart cut off
 * marked failed, their half-written files removed, and the setup code in the log while setup is open.
 * With no usable data folder there's nothing to prepare; housekeeping's first run logs why.
 */
export async function prepareDataFolder(env: Env, origin: string): Promise<void> {
  if (env.DATA_FOLDER_PROBLEM) return;
  await ensureMigrated(env.DB);
  await ensureEncryptionKey(env);
  await reopenSetupIfAsked(env);
  await failInterruptedPosts(env);
  await env.MEDIA.removePartFiles();
  if (await isSetupOpen(env.DB)) await logSetupCode(env, origin);
}

/** The app with the built dashboard in `staticDir` behind it. */
export function createNodeApp(env: Env, staticDir: string): Hono {
  const app = new Hono();
  app.use(async (c, next) => {
    // A fresh context per request: the MCP OAuth server puts the caller's grant in ctx.props.
    const ctx = {
      // The work runs anyway; a failure is logged rather than left an unhandled rejection that stops the server.
      waitUntil: (promise: Promise<unknown>) => void promise.catch((error: unknown) => console.error("background work failed", error)),
      passThroughOnException: () => {},
      props: {},
    } satisfies ExecutionContext;
    setRemoteAddress(c.req.raw, getConnInfo(c).remote.address);
    // The app also refuses other hosts, so the dashboard is refused there too.
    if (APP_PATHS.test(c.req.path) || !isLocalRequest(c.req.raw)) return handleAppRequest(c.req.raw, env, ctx);
    await next();
  });
  app.use(addSecurityHeaders());
  app.use(serveStatic({ root: staticDir }));
  app.use(serveStatic({ root: staticDir, path: "index.html" }));
  return app;
}

/**
 * Serves the app, with the built dashboard in `staticDir`, on `port`. A video upload can take hours, so
 * a request is never cut off for its length; its headers still have to arrive in time.
 */
export function serveApp(env: Env, staticDir: string, port: number, hostname: string): Server {
  return serve({ fetch: createNodeApp(env, staticDir).fetch, port, hostname, serverOptions: { requestTimeout: 0, headersTimeout: 60_000 } }) as Server;
}

/**
 * Stops taking requests, drops the open ones and closes the database. An upload cut off here is failed
 * at the next start (see prepareDataFolder), so it isn't waited for.
 */
export function stopServer(server: Server, env: Env): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => {
      env.DB?.close();
      resolve();
    });
    server.closeAllConnections();
  });
}
