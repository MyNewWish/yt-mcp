// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

import { describe, expect, it, vi } from "vitest";
import initialSql from "../migrations/0001_initial.sql";
import signInSql from "../migrations/0002_sign_in.sql";
import accountsSql from "../migrations/0003_accounts.sql";
import postsSql from "../migrations/0004_posts.sql";
import mediaSql from "../migrations/0005_media.sql";
import retriesSql from "../migrations/0006_retries.sql";
import budgetsSql from "../migrations/0007_budgets.sql";
import mcpSql from "../migrations/0008_mcp.sql";
import { createDashboardCaller, ORIGIN } from "./testing/api-client";
import { createFakeContext, createFakeEnv, type FakeD1 } from "./testing/fake-env";
import { runUpkeep } from "./testing/run-upkeep";

/** A fresh copy of the Worker module, as a new isolate would load it after a deploy. */
async function loadWorker() {
  vi.resetModules();
  return (await import("./index")).default;
}

function buildRequest(path: string): Request {
  return new Request(`${ORIGIN}${path}`);
}

function readAppliedMigrations(db: FakeD1): string[] {
  return db.rows<{ name: string }>("SELECT name FROM d1_migrations ORDER BY id").map((r) => r.name);
}

function readTableNames(db: FakeD1): string[] {
  return db
    .rows<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .map((r) => r.name);
}

/** v0.1.0's migration files, as it shipped them. */
const V0_1_0_MIGRATIONS: [string, string][] = [
  ["0001_initial.sql", initialSql],
  ["0002_sign_in.sql", signInSql],
  ["0003_accounts.sql", accountsSql],
  ["0004_posts.sql", postsSql],
  ["0005_media.sql", mediaSql],
  ["0006_retries.sql", retriesSql],
  ["0007_budgets.sql", budgetsSql],
  ["0008_mcp.sql", mcpSql],
];

/** Sets up the database as an earlier release left it: its migration files applied and recorded, as wrangler would. */
function seedReleasedSchema(db: FakeD1, migrations: [string, string][]): void {
  db.sqlite.exec("CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)");
  for (const [name, sql] of migrations) {
    db.sqlite.exec(sql);
    db.sqlite.prepare("INSERT INTO d1_migrations (name) VALUES (?)").run(name);
  }
}

describe("the Worker", () => {
  it("answers an unknown route with a not_found error and the security headers", async () => {
    const worker = await loadWorker();
    const response = await worker.fetch(buildRequest("/auth/nothing-here"), createFakeEnv(), createFakeContext());

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: { code: "not_found", message: "No such route.", field: null } });
    expect(response.headers.get("content-security-policy")).toContain("default-src 'self'");
    expect(response.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(response.headers.get("strict-transport-security")).toBe("max-age=31536000; includeSubDomains");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
  });

  it("applies the bundled migrations on the first request and records each one", async () => {
    const worker = await loadWorker();
    const env = createFakeEnv();

    await worker.fetch(buildRequest("/api/setup"), env, createFakeContext());

    expect(readAppliedMigrations(env.DB)).toEqual(["0001_initial.sql", "0002_sign_in.sql", "0003_accounts.sql", "0004_posts.sql", "0005_media.sql", "0006_retries.sql", "0007_budgets.sql", "0008_mcp.sql", "0009_activity.sql"]);
    expect(readTableNames(env.DB)).toContain("settings");
  });

  it("brings a v0.1.0 database up to date, adding the activity table", async () => {
    const worker = await loadWorker();
    const env = createFakeEnv();
    seedReleasedSchema(env.DB, V0_1_0_MIGRATIONS);

    const response = await worker.fetch(buildRequest("/api/setup"), env, createFakeContext());

    expect(response.status).toBe(200);
    expect(readAppliedMigrations(env.DB).at(-1)).toBe("0009_activity.sql");
    expect(readTableNames(env.DB)).toContain("activity");
  });

  it("does not touch the schema again on later requests", async () => {
    const worker = await loadWorker();
    const env = createFakeEnv();
    await worker.fetch(buildRequest("/api/setup"), env, createFakeContext());
    env.DB.failNext = /d1_migrations/;

    const response = await worker.fetch(buildRequest("/api/bootstrap"), env, createFakeContext());

    expect(response.status).toBe(200);
    expect(env.DB.failNext).not.toBeNull();
  });

  it("runs each migration once when several isolates get their first request at the same time", async () => {
    const env = createFakeEnv();
    const isolates = [await loadWorker(), await loadWorker(), await loadWorker()];
    const requests = isolates.flatMap((worker) => [
      worker.fetch(buildRequest("/api/setup"), env, createFakeContext()),
      worker.fetch(buildRequest("/api/bootstrap"), env, createFakeContext()),
    ]);

    const responses = await Promise.all(requests);

    expect(responses.map((r) => r.status)).toEqual([200, 200, 200, 200, 200, 200]);
    expect(readAppliedMigrations(env.DB)).toEqual(["0001_initial.sql", "0002_sign_in.sql", "0003_accounts.sql", "0004_posts.sql", "0005_media.sql", "0006_retries.sql", "0007_budgets.sql", "0008_mcp.sql", "0009_activity.sql"]);
  });

  it("answers 500 while the database is unreachable and migrates on the next request", async () => {
    const worker = await loadWorker();
    const env = createFakeEnv();
    env.DB.failNext = /d1_migrations/;

    const failed = await worker.fetch(buildRequest("/api/setup"), env, createFakeContext());
    const next = await worker.fetch(buildRequest("/api/setup"), env, createFakeContext());

    expect(failed.status).toBe(500);
    expect(await failed.json()).toEqual({
      error: { code: "internal", message: "The database isn't ready. Try again in a moment.", field: null },
    });
    expect(next.status).toBe(200);
    expect(readAppliedMigrations(env.DB)).toEqual(["0001_initial.sql", "0002_sign_in.sql", "0003_accounts.sql", "0004_posts.sql", "0005_media.sql", "0006_retries.sql", "0007_budgets.sql", "0008_mcp.sql", "0009_activity.sql"]);
  });

  it("applies migrations from the maintenance alarm too", async () => {
    const env = createFakeEnv();

    await runUpkeep(env);

    expect(readAppliedMigrations(env.DB)).toEqual(["0001_initial.sql", "0002_sign_in.sql", "0003_accounts.sql", "0004_posts.sql", "0005_media.sql", "0006_retries.sql", "0007_budgets.sql", "0008_mcp.sql", "0009_activity.sql"]);
  });
});

describe("who the Worker answers", () => {
  it.each(["http://localhost:8787", "http://127.0.0.1:8787", "http://host.docker.internal:8787"])("answers a request addressed to %s", async (origin) => {
    const worker = await loadWorker();

    const response = await worker.fetch(new Request(`${origin}/api/setup`), createFakeEnv(), createFakeContext());

    expect(response.status).toBe(200);
  });

  it.each(["https://evil.example/api/bootstrap", "http://attacker.example:8787/api/setup", "http://attacker.example:8787/mcp"])("refuses %s, as it isn't addressed to this machine", async (url) => {
    const worker = await loadWorker();

    const response = await worker.fetch(new Request(url), createFakeEnv(), createFakeContext());

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { code: "forbidden" } });
  });

  it("refuses a dashboard change from another site, or with an empty Origin, and allows its own", async () => {
    const call = createDashboardCaller(createFakeEnv());

    const foreign = await call("POST", "/api/connectors/youtube/connect", {}, { origin: "https://evil.example" });
    const empty = await call("POST", "/api/connectors/youtube/connect", {}, { origin: "" });
    const own = await call("POST", "/api/connectors/youtube/connect", {});

    expect(foreign.status).toBe(403);
    expect(empty.status).toBe(403);
    expect(own.status).not.toBe(403);
  });
});
