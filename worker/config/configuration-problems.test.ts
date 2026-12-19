// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// Configuration problems through the Worker (seam 1): each bad value is named on the setup page or in
// the bootstrap, by variable and severity, and never repeats the value.
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, inject, it, vi } from "vitest";
import type { Bootstrap, ConfigurationProblem, SetupState } from "../../shared/api";
import { encryptJson } from "../crypto";
import type { Env } from "../env";
import { openEnv } from "../node/node-app";
import { createDashboardCaller, ORIGIN } from "../testing/api-client";
import { fetchApp, createFakeEnv, type FakeEnv } from "../testing/fake-env";
import { createFakeNetwork } from "../testing/fake-network";
import { authorizeMcpClient, postMcp } from "../testing/mcp-client";

beforeEach(() => {
  vi.stubGlobal("fetch", createFakeNetwork().fetch);
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** A working instance: a fresh data folder and a strong ENCRYPTION_KEY. */
function createWorkingEnv(): FakeEnv {
  return createFakeEnv();
}

async function readSetup(env: Env): Promise<SetupState> {
  const response = await fetchApp(new Request(`${ORIGIN}/api/setup`), env);
  return (await response.json()) as SetupState;
}

async function readBootstrapProblems(env: Env): Promise<ConfigurationProblem[]> {
  const call = createDashboardCaller(env);
  return (await call<Bootstrap>("GET", "/api/bootstrap")).body.configurationProblems;
}

/** Saves a login encrypted with the current key, as when it was weak but still accepted. */
async function seedSavedLogin(env: FakeEnv): Promise<void> {
  await readSetup(env); // migrates the database
  env.DB.sqlite
    .prepare("INSERT INTO connections (id, connector_id, status, tokens_encrypted, connected_at) VALUES ('con_old', 'youtube', 'active', ?, 0)")
    .run(await encryptJson(env.ENCRYPTION_KEY, { accessToken: "t" }));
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
  { name: "a short key on a fresh instance", change: (env) => (env.ENCRYPTION_KEY = "password"), variable: "ENCRYPTION_KEY", severity: "blocking", value: "password" },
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

  it("lets a fresh start run with no key at all: yt-mcp makes its own", async () => {
    const env = createFakeEnv();
    Object.assign(env, { ENCRYPTION_KEY: undefined });

    const setup = await readSetup(env);

    expect(setup).toMatchObject({ isReady: true, needsEncryptionKey: false, configurationProblems: [] });
  });

  it("asks the setup page to offer a new key when the key is weak on a fresh instance", async () => {
    const env = createWorkingEnv();
    expect((await readSetup(env)).needsEncryptionKey).toBe(false);

    env.ENCRYPTION_KEY = "short-key";
    expect((await readSetup(env)).needsEncryptionKey).toBe(true);
  });

  it("is only a warning once a login is saved, so the owner chooses when to change it", async () => {
    const env = createWorkingEnv();
    env.ENCRYPTION_KEY = "short-key";
    await seedSavedLogin(env);

    const setup = await readSetup(env);
    const problems = await readBootstrapProblems(env);

    expect(setup.isReady).toBe(true);
    expect(problems).toEqual([expect.objectContaining({ variable: "ENCRYPTION_KEY", severity: "warning" })]);
    expect(problems[0]?.fix).toMatch(/reconnect/i);
  });
});

describe("while a blocking problem remains", () => {
  it("refuses the dashboard API and MCP, even with a valid token, but still answers the setup state", async () => {
    const env = createWorkingEnv();
    const { accessToken } = await authorizeMcpClient(env);
    env.ENCRYPTION_KEY = "short-key";
    const call = createDashboardCaller(env);

    const bootstrap = await call<{ error: { code: string } }>("GET", "/api/bootstrap");
    const mcp = await postMcp(env, accessToken, { jsonrpc: "2.0", id: 1, method: "tools/list" });
    const setup = await readSetup(env);

    expect(bootstrap.status).toBe(503);
    expect(bootstrap.body.error.code).toBe("not_configured");
    expect(mcp.status).toBe(503);
    expect(((await mcp.json()) as { error: { code: string } }).error.code).toBe("not_configured");
    expect(setup.isReady).toBe(false);
  });

  it("answers the setup page when the data folder can't be used, and refuses /mcp", async () => {
    const env = await openEnv(join(createFile("not-a-folder"), "data"), {});

    const setup = await readSetup(env);
    const mcp = await postMcp(env, null, { jsonrpc: "2.0", id: 1, method: "tools/list" });

    expect(setup.isReady).toBe(false);
    expect(mcp.status).toBe(503);
  });
});

describe("a data folder yt-mcp can't use", () => {
  it("names a data folder it can't write to, with what to do", async () => {
    const dataDir = join(createFile("not-a-folder"), "data");

    const setup = await readSetup(await openEnv(dataDir, {}));

    expect(setup.configurationProblems).toEqual([
      expect.objectContaining({ code: "data_folder_unwritable", variable: dataDir, severity: "blocking", fix: expect.stringMatching(/writ/) }),
    ]);
  });

  it("names a database that won't open, with what to do", async () => {
    const dataDir = mkdtempSync(join(inject("testRoot"), "data-"));
    writeFileSync(join(dataDir, "yt-mcp.db"), "this is not a database, just text that fills the file's header and more");

    const setup = await readSetup(await openEnv(dataDir, {}));

    expect(setup.configurationProblems).toEqual([
      expect.objectContaining({ code: "database_unusable", variable: join(dataDir, "yt-mcp.db"), severity: "blocking", fix: expect.stringMatching(/backup|move/i) }),
    ]);
  });

  it("names a database whose migrations fail, with what to do", async () => {
    const dataDir = mkdtempSync(join(inject("testRoot"), "data-"));
    const db = new DatabaseSync(join(dataDir, "yt-mcp.db"));
    // A table the first migration creates, already there with another shape: its CREATE TABLE fails.
    db.exec("CREATE TABLE settings (other TEXT)");
    db.close();

    const setup = await readSetup(await openEnv(dataDir, {}));

    expect(setup.configurationProblems).toEqual([expect.objectContaining({ code: "database_unusable", severity: "blocking" })]);
  });

  it("opens a working data folder with no problem", async () => {
    const env = await openEnv(mkdtempSync(join(inject("testRoot"), "data-")), {});

    expect(await readSetup(env)).toMatchObject({ isReady: true, configurationProblems: [] });
  });
});

/** A plain file in the test folder, so a folder can't be made under it. */
function createFile(name: string): string {
  const path = join(mkdtempSync(join(inject("testRoot"), "file-")), name);
  writeFileSync(path, "");
  return path;
}

describe("privacy", () => {
  it("shows warnings in the bootstrap only, never on the setup response", async () => {
    const env = createWorkingEnv();
    env.ENCRYPTION_KEY = "short-key";
    await seedSavedLogin(env);

    const setup = await readSetup(env);
    const problems = await readBootstrapProblems(env);

    expect(setup.configurationProblems).toEqual([]);
    expect(problems.map((p) => p.variable).sort()).toEqual(["ENCRYPTION_KEY"]);
  });
});
