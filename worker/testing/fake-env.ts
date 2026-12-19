// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * The Env tests get (spec, seam 1): the real Node storage on a fresh temporary data folder, an upload
 * queue that runs only when the test calls `env.UPLOADS.run()`, and doubles for the Durable Objects
 * left. The database adds two test hooks on top of the real one.
 */
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { inject } from "vitest";
import type { Env } from "../env";
import { ConnectionObject } from "../scheduler/connection-object";
import { runUpload } from "../scheduler/run-post";
import { UploadQueue } from "../scheduler/upload-queue";
import { MaintenanceObject } from "../maintenance/maintenance-object";
import { createNodeApp } from "../node/node-app";
import { MediaFolder } from "../storage/media-folder";
import { SqliteDatabase, type Statement } from "../storage/sqlite-database";
import { SqliteKV } from "../storage/sqlite-kv";
import { FakeDurableObjectNamespace } from "./fake-durable-objects";

/** D1 rejects statements with more bound parameters than this; checked while the Worker still runs on D1. */
const D1_PARAM_LIMIT = 100;

/** The real database, plus D1's parameter cap and a simulated outage. */
export class TestDatabase extends SqliteDatabase {
  /** Throw from the next statement whose SQL matches, as a database outage would. */
  failNext: RegExp | null = null;

  override execute(statement: Statement): ReturnType<SqliteDatabase["execute"]> {
    if (this.failNext?.test(statement.sql)) {
      this.failNext = null;
      throw new Error("D1_ERROR: simulated outage");
    }
    if (statement.params.length > D1_PARAM_LIMIT) throw new Error("D1_ERROR: too many SQL variables");
    return super.execute(statement);
  }
}

/** The Env tests get. */
export type FakeEnv = Env & { DB: TestDatabase; MEDIA: MediaFolder; CONNECTION: FakeDurableObjectNamespace<ConnectionObject>; MAINTENANCE: FakeDurableObjectNamespace<MaintenanceObject> };

/** An Env for tests, on a fresh empty data folder, or on `dataDir` as a restarted server would open it. */
export function createFakeEnv(dataDir = mkdtempSync(join(inject("testRoot"), "data-"))): FakeEnv {
  const db = new TestDatabase(join(dataDir, "yt-mcp.db"));
  const env: FakeEnv = {
    DB: db,
    MEDIA: new MediaFolder(join(dataDir, "media")),
    UPLOADS: new UploadQueue((postId) => runUpload(env, postId), false),
    CONNECTION: new FakeDurableObjectNamespace((state) => new ConnectionObject(state, env)),
    MAINTENANCE: new FakeDurableObjectNamespace((state) => new MaintenanceObject(state, env)),
    ASSETS: {} as Fetcher,
    OAUTH_KV: new SqliteKV(db.sqlite) as unknown as KVNamespace,
    ENCRYPTION_KEY: "test-encryption-key-of-32-characters",
  } as unknown as FakeEnv;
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

const apps = new WeakMap<Env, ReturnType<typeof createNodeApp>>();

/** Sends a request to the app built the way the Node server builds it, one app per Env. */
export async function fetchApp(request: Request, env: Env): Promise<Response> {
  let app = apps.get(env);
  if (!app) {
    app = createNodeApp(env, writeTestDashboard());
    apps.set(env, app);
  }
  return app.fetch(request);
}
