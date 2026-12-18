// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// Configuration problems through the Worker (seam 1): each bad value is named on the setup page or in
// the bootstrap, by variable and severity, and never repeats the value.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Bootstrap, ConfigurationProblem, SetupState } from "../../shared/api";
import { encryptJson } from "../crypto";
import type { Env } from "../env";
import worker from "../index";
import { createDashboardCaller, ORIGIN } from "../testing/api-client";
import { createFakeContext, createFakeEnv, type FakeEnv } from "../testing/fake-env";
import { createFakeNetwork } from "../testing/fake-network";

beforeEach(() => {
  vi.stubGlobal("fetch", createFakeNetwork().fetch);
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** A working instance: every binding, a strong ENCRYPTION_KEY and a strong MCP_KEY. */
function createWorkingEnv(): FakeEnv {
  return createFakeEnv();
}

async function readSetup(env: Env): Promise<SetupState> {
  const response = await worker.fetch(new Request(`${ORIGIN}/api/setup`), env, createFakeContext());
  return (await response.json()) as SetupState;
}

async function readBootstrapProblems(env: Env): Promise<ConfigurationProblem[]> {
  const call = createDashboardCaller(env);
  return (await call<Bootstrap>("GET", "/api/bootstrap")).body.configurationProblems;
}

/** Saves an Account the way v0.1.0 did, when a weak key was still accepted. */
async function seedAccountFromOlderVersion(env: FakeEnv): Promise<void> {
  await readSetup(env); // migrates the database
  env.DB.sqlite.prepare(
    `INSERT INTO accounts (id, provider_id, platform_user_id, label, status, tokens_encrypted, meta, created_at)
     VALUES ('acc_old', 'bluesky', 'did:plc:old', 'old', 'active', ?, '{}', 0)`,
  ).run(await encryptJson(env.ENCRYPTION_KEY, { accessToken: "t" }));
}

interface BadValueRow {
  name: string;
  change: (env: FakeEnv) => void;
  variable: string;
  severity: ConfigurationProblem["severity"];
  /** Text that must not appear in the message or the fix. */
  value: string | null;
}

const BAD_VALUES: BadValueRow[] = [
  { name: "a missing key", change: (env) => (env.ENCRYPTION_KEY = ""), variable: "ENCRYPTION_KEY", severity: "blocking", value: null },
  { name: "a short key on a fresh instance", change: (env) => (env.ENCRYPTION_KEY = "password"), variable: "ENCRYPTION_KEY", severity: "blocking", value: "password" },
  { name: "a missing MCP_KEY", change: (env) => (env.MCP_KEY = ""), variable: "MCP_KEY", severity: "blocking", value: null },
  { name: "a short MCP_KEY", change: (env) => (env.MCP_KEY = "short-mcp-key"), variable: "MCP_KEY", severity: "blocking", value: "short-mcp-key" },
  ...(["DB", "MEDIA", "DELIVERY", "ACCOUNT", "MAINTENANCE", "ASSETS"] as const).map(
    (binding): BadValueRow => ({
      name: `a missing ${binding} binding`,
      change: (env) => delete (env as Partial<Env>)[binding],
      variable: binding,
      severity: "blocking",
      value: null,
    }),
  ),
];

describe("each bad value", () => {
  it.each(BAD_VALUES)("names $name by variable and severity, without its value", async ({ change, variable, severity, value }) => {
    const env = createWorkingEnv();
    change(env);

    const problems = severity === "blocking" ? (await readSetup(env)).configurationProblems : await readBootstrapProblems(env);
    const problem = problems.find((p) => p.variable === variable);

    expect(problem).toMatchObject({ variable, severity });
    expect(problem?.message).toBeTruthy();
    expect(problem?.fix).toBeTruthy();
    if (value) expect(`${problem?.message} ${problem?.fix}`).not.toContain(value);
  });

  it("reports nothing for a working instance", async () => {
    const env = createWorkingEnv();

    expect(await readSetup(env)).toMatchObject({ isReady: true, configurationProblems: [] });
    expect(await readBootstrapProblems(env)).toEqual([]);
  });
});

describe("a weak ENCRYPTION_KEY", () => {
  it("is blocking on a fresh instance", async () => {
    const env = createWorkingEnv();
    env.ENCRYPTION_KEY = "short-key";

    const setup = await readSetup(env);

    expect(setup.isReady).toBe(false);
    expect(setup.configurationProblems).toEqual([expect.objectContaining({ variable: "ENCRYPTION_KEY", severity: "blocking" })]);
  });

  it("lets a fresh start run with no ENCRYPTION_KEY or MCP_KEY: not ready, with both named and both keys offered", async () => {
    const env = createFakeEnv();
    Object.assign(env, { ENCRYPTION_KEY: undefined, MCP_KEY: undefined });

    const setup = await readSetup(env);

    expect(setup).toMatchObject({ isReady: false, needsEncryptionKey: true, needsMcpKey: true });
    expect(setup.configurationProblems.map((problem) => problem.code)).toEqual(expect.arrayContaining(["encryption_key_missing", "mcp_key_missing"]));
  });

  it("asks the setup page to offer a new key when the key is missing or weak on a fresh instance", async () => {
    const env = createWorkingEnv();
    expect((await readSetup(env)).needsEncryptionKey).toBe(false);

    env.ENCRYPTION_KEY = "short-key";
    expect((await readSetup(env)).needsEncryptionKey).toBe(true);

    env.ENCRYPTION_KEY = "";
    expect((await readSetup(env)).needsEncryptionKey).toBe(true);
  });

  it("is only a warning once an Account exists, so the owner chooses when to change it", async () => {
    const env = createWorkingEnv();
    env.ENCRYPTION_KEY = "short-key";
    await seedAccountFromOlderVersion(env);

    const setup = await readSetup(env);
    const problems = await readBootstrapProblems(env);

    expect(setup.isReady).toBe(true);
    expect(problems).toEqual([expect.objectContaining({ variable: "ENCRYPTION_KEY", severity: "warning" })]);
    expect(problems[0]?.fix).toMatch(/reconnect/i);
  });
});

describe("MCP_KEY", () => {
  it.each([
    ["missing", "", "mcp_key_missing"],
    ["shorter than 32 characters", "short-mcp-key", "mcp_key_weak"],
  ])("when %s, is blocking and asks the setup page for a key, without repeating it", async (_, key, code) => {
    const env = createWorkingEnv();
    env.MCP_KEY = key;

    const setup = await readSetup(env);

    expect(setup).toMatchObject({ isReady: false, needsMcpKey: true, needsEncryptionKey: false });
    expect(setup.configurationProblems).toEqual([expect.objectContaining({ code, variable: "MCP_KEY", severity: "blocking" })]);
    if (key) expect(JSON.stringify(setup)).not.toContain(key);
  });

  it("asks for no key when it's strong", async () => {
    expect((await readSetup(createWorkingEnv())).needsMcpKey).toBe(false);
  });
});

describe("while a blocking problem remains", () => {
  it("refuses the dashboard API and MCP, but still answers the setup state", async () => {
    const env = createWorkingEnv();
    delete (env as Partial<FakeEnv>).ENCRYPTION_KEY;
    const call = createDashboardCaller(env);

    const bootstrap = await call<{ error: { code: string } }>("GET", "/api/bootstrap");
    const mcp = await worker.fetch(new Request(`${ORIGIN}/mcp`, { method: "POST", headers: { authorization: `Bearer ${env.MCP_KEY}` } }), env, createFakeContext());
    const setup = await readSetup(env);

    expect(bootstrap.status).toBe(503);
    expect(bootstrap.body.error.code).toBe("not_configured");
    expect(mcp.status).toBe(503);
    expect(setup.isReady).toBe(false);
  });
});

describe("privacy", () => {
  it("shows warnings in the bootstrap only, never on the setup response", async () => {
    const env = createWorkingEnv();
    env.ENCRYPTION_KEY = "short-key";
    await seedAccountFromOlderVersion(env);

    const setup = await readSetup(env);
    const problems = await readBootstrapProblems(env);

    expect(setup.configurationProblems).toEqual([]);
    expect(problems.map((p) => p.variable).sort()).toEqual(["ENCRYPTION_KEY"]);
  });
});
