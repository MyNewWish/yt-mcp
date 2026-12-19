// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * The Env tests get (spec, seam 1): the real Node storage on a fresh temporary data folder, an upload
 * queue that runs only when the test calls `env.UPLOADS.run()`. The database adds a simulated outage on
 * top of the real one; housekeeping runs only when the test calls `runUpkeep`.
 */
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { inject } from "vitest";
import type { Env } from "../env";
import { runUpload } from "../scheduler/run-post";
import { UploadQueue } from "../scheduler/upload-queue";
import { createNodeApp, prepareDataFolder } from "../node/node-app";
import { MediaFolder } from "../storage/media-folder";
import { SqliteDatabase, type Statement } from "../storage/sqlite-database";
import { SqliteKV } from "../storage/sqlite-kv";

/** The real database, plus a simulated outage. */
export class TestDatabase extends SqliteDatabase {
  /** Throw from the next statement whose SQL matches, as a database outage would. */
  failNext: RegExp | null = null;

  override execute(statement: Statement): ReturnType<SqliteDatabase["execute"]> {
    if (this.failNext?.test(statement.sql)) {
      this.failNext = null;
      throw new Error("simulated database outage");
    }
    return super.execute(statement);
  }
}

/** The Env tests get. */
export type FakeEnv = Env & { DB: TestDatabase };

/** An Env for tests, on a fresh empty data folder, or on `dataDir` as a restarted server would open it. */
export function createFakeEnv(dataDir = mkdtempSync(join(inject("testRoot"), "data-"))): FakeEnv {
  const db = new TestDatabase(join(dataDir, "yt-mcp.db"));
  const env: FakeEnv = {
    DB: db,
    MEDIA: new MediaFolder(join(dataDir, "media")),
    UPLOADS: new UploadQueue((postId) => runUpload(env, postId), false),
    OAUTH_KV: new SqliteKV(db.sqlite),
    ENCRYPTION_KEY: "test-encryption-key-of-32-characters",
  };
  return env;
}

/** The files in the media folder, `.part` files included. */
export function listMediaFiles(env: FakeEnv): string[] {
  return readdirSync(env.MEDIA.dir).sort();
}

/** A stand-in for the built dashboard: an index.html and one asset, in a folder of its own so parallel test files don't rewrite it while it's read. */
export function writeTestDashboard(): string {
  const dir = mkdtempSync(join(inject("testRoot"), "dist-"));
  mkdirSync(join(dir, "assets"), { recursive: true });
  writeFileSync(join(dir, "index.html"), "<!doctype html><title>test dashboard</title>\n");
  writeFileSync(join(dir, "assets", "app.js"), "console.log('app');\n");
  return dir;
}

const apps = new WeakMap<Env, Promise<ReturnType<typeof createNodeApp>>>();

/**
 * Sends a request to the app built and started the way the Node server does it, one app per Env, from
 * `remoteAddress` as the socket's address.
 */
export async function fetchApp(request: Request, env: Env, remoteAddress = "127.0.0.1"): Promise<Response> {
  let app = apps.get(env);
  if (!app) {
    app = prepareDataFolder(env, new URL(request.url).origin).then(() => createNodeApp(env, writeTestDashboard()));
    apps.set(env, app);
  }
  // The bindings @hono/node-server hands the app, cut to the socket's address.
  return (await app).fetch(request, { incoming: { socket: { remoteAddress } } });
}
