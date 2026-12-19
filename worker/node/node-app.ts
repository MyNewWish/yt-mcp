// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * yt-mcp as the Node server runs it: the app answers its own paths, and every other path is a file of
 * the built dashboard, or the dashboard's index.html so its client-side routes load.
 */
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { isSetupOpen, logSetupCode, reopenSetupIfAsked } from "../auth/setup-store";
import { ensureEncryptionKey } from "../config/encryption-key";
import { ensureMigrated } from "../db/migrate";
import type { Env } from "../env";
import { isLocalRequest } from "../http/local-host";
import { addSecurityHeaders } from "../http/security-headers";
import { failInterruptedPosts } from "../scheduler/run-post";
import type { MediaFolder } from "../storage/media-folder";
import worker from "../index";

/** The paths the app answers before any static file: the same list wrangler's `run_worker_first` had. */
const APP_PATHS = /^\/((api|auth|media|oauth|mcp|\.well-known)(\/|$)|authorize$)/;

/**
 * Gets a data folder ready before the first request: migrations, the key, Posts a restart cut off
 * marked failed, their half-written files removed, and the setup code in the log while setup is open.
 */
export async function prepareDataFolder(env: Env, origin: string): Promise<void> {
  await ensureMigrated(env.DB);
  await ensureEncryptionKey(env);
  await reopenSetupIfAsked(env);
  await failInterruptedPosts(env);
  await (env.MEDIA as unknown as MediaFolder).removePartFiles();
  if (await isSetupOpen(env.DB)) await logSetupCode(env, origin);
}

/** The app with the built dashboard in `staticDir` behind it. */
export function createNodeApp(env: Env, staticDir: string): Hono {
  const app = new Hono();
  app.use(async (c, next) => {
    // A fresh context per request: the MCP OAuth server puts the caller's grant in ctx.props.
    const ctx = { waitUntil: () => {}, passThroughOnException: () => {}, props: {} } as unknown as ExecutionContext;
    // The app also refuses other hosts, so the dashboard is refused there too.
    if (APP_PATHS.test(c.req.path) || !isLocalRequest(c.req.raw)) return worker.fetch(c.req.raw, env, ctx);
    await next();
  });
  app.use(addSecurityHeaders());
  app.use(serveStatic({ root: staticDir }));
  app.use(serveStatic({ root: staticDir, path: "index.html" }));
  return app;
}
