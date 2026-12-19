// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

import { describe, expect, it, vi } from "vitest";
import { createDashboardCaller, ORIGIN } from "./testing/api-client";
import { createFakeContext, createFakeEnv, type TestDatabase } from "./testing/fake-env";
import { runUpkeep } from "./testing/run-upkeep";

/** A fresh copy of the Worker module, as a new isolate would load it after a deploy. */
async function loadWorker() {
  vi.resetModules();
  return (await import("./index")).default;
}

function buildRequest(path: string): Request {
  return new Request(`${ORIGIN}${path}`);
}

function readAppliedMigrations(db: TestDatabase): string[] {
  return db.rows<{ name: string }>("SELECT name FROM d1_migrations ORDER BY id").map((r) => r.name);
}

function readTableNames(db: TestDatabase): string[] {
  return db
    .rows<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .map((r) => r.name);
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

    expect(readAppliedMigrations(env.DB)).toEqual(["0001_initial.sql"]);
    expect(readTableNames(env.DB)).toContain("settings");
  });

  it("does not touch the schema again on later requests", async () => {
    const worker = await loadWorker();
    const env = createFakeEnv();
    await worker.fetch(buildRequest("/api/setup"), env, createFakeContext());
    env.DB.failNext = /d1_migrations/;

    const response = await worker.fetch(buildRequest("/api/setup"), env, createFakeContext());

    expect(response.status).toBe(200);
    expect(env.DB.failNext).not.toBeNull();
  });

  it("runs each migration once when several isolates get their first request at the same time", async () => {
    const env = createFakeEnv();
    const isolates = [await loadWorker(), await loadWorker(), await loadWorker()];
    const requests = isolates.flatMap((worker) => [
      worker.fetch(buildRequest("/api/setup"), env, createFakeContext()),
      worker.fetch(buildRequest("/api/setup"), env, createFakeContext()),
    ]);

    const responses = await Promise.all(requests);

    expect(responses.map((r) => r.status)).toEqual([200, 200, 200, 200, 200, 200]);
    expect(readAppliedMigrations(env.DB)).toEqual(["0001_initial.sql"]);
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
    expect(readAppliedMigrations(env.DB)).toEqual(["0001_initial.sql"]);
  });

  it("applies migrations from the maintenance alarm too", async () => {
    const env = createFakeEnv();

    await runUpkeep(env);

    expect(readAppliedMigrations(env.DB)).toEqual(["0001_initial.sql"]);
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
