// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// Configuration problems in the log, through the app (seam 1): once per process, and again on every
// housekeeping run. Its own file, because each test file is a fresh process.
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, inject, it, vi } from "vitest";
import { openEnv, prepareDataFolder } from "../node/node-app";
import { ORIGIN } from "../testing/api-client";
import { fetchApp, createFakeEnv, type FakeEnv } from "../testing/fake-env";
import { createFakeNetwork } from "../testing/fake-network";
import { runUpkeep } from "../testing/run-upkeep";

let logs: string[];

beforeEach(() => {
  vi.stubGlobal("fetch", createFakeNetwork().fetch);
  logs = [];
  const record = (...args: unknown[]) => void logs.push(args.map(String).join(" "));
  vi.spyOn(console, "error").mockImplementation(record);
  vi.spyOn(console, "warn").mockImplementation(record);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function runCron(env: FakeEnv) {
  return runUpkeep(env);
}

describe("logging configuration problems", () => {
  it("logs a problem once across requests in one process, and again on each maintenance run", async () => {
    const env = createFakeEnv();
    env.ENCRYPTION_KEY = "short-key";

    for (let i = 0; i < 3; i++) await fetchApp(new Request(`${ORIGIN}/api/setup`), env);
    const afterRequests = logs.filter((line) => line.startsWith("yt-mcp config:") && line.includes("ENCRYPTION_KEY"));
    await runCron(env);
    await runCron(env);
    const afterCrons = logs.filter((line) => line.startsWith("yt-mcp config:") && line.includes("ENCRYPTION_KEY"));

    expect(afterRequests).toHaveLength(1);
    expect(afterCrons).toHaveLength(3);
    expect(afterCrons.join("\n")).not.toContain("short-key");
  });

  it("logs an unusable data folder on each maintenance run, which then stops", async () => {
    const dataDir = mkdtempSync(join(inject("testRoot"), "data-"));
    writeFileSync(join(dataDir, "yt-mcp.db"), "this is not a database, just text that fills the file's header and more");
    const env = await openEnv(dataDir, {});

    await prepareDataFolder(env, ORIGIN);
    await expect(runCron(env as FakeEnv)).resolves.toBeUndefined();
    await runCron(env as FakeEnv);

    expect(logs.filter((line) => line.startsWith(`yt-mcp config: blocking ${join(dataDir, "yt-mcp.db")}:`))).toHaveLength(2);
  });
});
