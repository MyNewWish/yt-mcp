// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { ORIGIN } from "../testing/api-client";
import { createFakeEnv, fetchApp, listMediaFiles, TestDatabase, type FakeEnv } from "../testing/fake-env";
import { prepareDataFolder } from "./node-app";

function readAppliedMigrations(db: TestDatabase): string[] {
  return db.rows<{ name: string }>("SELECT name FROM d1_migrations ORDER BY id").map((r) => r.name);
}

describe("the Node server's app", () => {
  it.each(["/", "/posts", "/channels/ch_1/settings"])("serves the dashboard at %s", async (path) => {
    const response = await fetchApp(new Request(`${ORIGIN}${path}`), createFakeEnv());

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/html");
    expect(await response.text()).toContain("<title>test dashboard</title>");
    expect(response.headers.get("content-security-policy")).toContain("default-src 'self'");
  });

  it("serves a built file as itself", async () => {
    const response = await fetchApp(new Request(`${ORIGIN}/assets/app.js`), createFakeEnv());

    expect(response.status).toBe(200);
    expect(await response.text()).toBe("console.log('app');\n");
  });

  it.each(["/api/nothing", "/auth/nothing", "/media/nothing", "/oauth/nothing", "/.well-known/nothing"])("never answers the app's path %s with the dashboard", async (path) => {
    const response = await fetchApp(new Request(`${ORIGIN}${path}`), createFakeEnv());

    expect(response.headers.get("content-type")).not.toContain("text/html");
    expect(response.status).toBeGreaterThanOrEqual(400);
  });

  it("refuses the dashboard on a host name that isn't this machine", async () => {
    const response = await fetchApp(new Request("http://attacker.example:8787/"), createFakeEnv());

    expect(response.status).toBe(403);
  });
});

describe("starting on a data folder", () => {
  it("applies the migrations on a fresh folder and skips them when current", async () => {
    const env = createFakeEnv();

    await prepareDataFolder(env, ORIGIN);
    // A restart: the same file, opened again.
    const reopened = new TestDatabase(env.DB.sqlite.location()!);
    reopened.failNext = /INSERT INTO d1_migrations/;
    await prepareDataFolder({ ...env, DB: reopened } as FakeEnv, ORIGIN);

    expect(readAppliedMigrations(reopened)).toEqual(["0001_initial.sql", "0002_drop_step_columns.sql"]);
    expect(reopened.failNext).not.toBeNull();
  });

  it("removes the .part files a server stopped mid-upload left, and keeps finished files", async () => {
    const env = createFakeEnv();
    writeFileSync(join(env.MEDIA.dir, "med_kept"), "video");
    writeFileSync(join(env.MEDIA.dir, "med_cut.0b6c1d2e.part"), "half a video");

    await prepareDataFolder(env, ORIGIN);

    expect(listMediaFiles(env)).toEqual(["med_kept"]);
  });

  it("prints the setup code while setup is open", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    await prepareDataFolder(createFakeEnv(), ORIGIN);

    expect(log).toHaveBeenCalledWith(expect.stringMatching(/^yt-mcp setup code: \S+ \(enter it on the setup page at http:\/\/localhost:8787\)$/));
    log.mockRestore();
  });
});
