// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// Configuration problems in Workers Logs, through the Worker (seam 1): once per isolate, and again
// on every cron run. Its own file, because each test file is a fresh isolate.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../index";
import { createFakeContext, createFakeEnv, type FakeEnv } from "../testing/fake-env";
import { createFakeNetwork } from "../testing/fake-network";
import { ORIGIN, withGitHubSignIn } from "../testing/sign-in";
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
  it("logs a problem once across requests in one isolate, and again on each maintenance run", async () => {
    const env = withGitHubSignIn(createFakeEnv());
    env.ALLOWED_EMAILS = "owner@example.com;ops@example.com";

    for (let i = 0; i < 3; i++) await worker.fetch(new Request(`${ORIGIN}/api/setup`), env, createFakeContext());
    const afterRequests = logs.filter((line) => line.startsWith("fanout config:") && line.includes("ALLOWED_EMAILS"));
    await runCron(env);
    await runCron(env);
    const afterCrons = logs.filter((line) => line.startsWith("fanout config:") && line.includes("ALLOWED_EMAILS"));

    expect(afterRequests).toHaveLength(1);
    expect(afterCrons).toHaveLength(3);
    expect(afterCrons.join("\n")).not.toContain("ops@example.com");
  });

  it("stops the maintenance run early when the database binding is missing", async () => {
    const env = withGitHubSignIn(createFakeEnv()) as Partial<ReturnType<typeof createFakeEnv>>;
    delete env.DB;

    await expect(runCron(env as FakeEnv)).resolves.toBeUndefined();
    expect(logs.some((line) => line.startsWith("fanout config: blocking DB:"))).toBe(true);
  });
});
