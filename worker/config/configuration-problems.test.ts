// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// Configuration problems through the Worker (seam 1): each bad value is named on the setup page or in
// the bootstrap, by variable and severity, and never repeats the value.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Bootstrap, ConfigurationProblem, SetupState } from "../../shared/api";
import { encryptJson } from "../crypto";
import type { Env } from "../env";
import worker from "../index";
import { createSignedInCaller } from "../testing/api-client";
import { createFakeContext, createFakeEnv, type FakeEnv } from "../testing/fake-env";
import { createFakeNetwork, type FakeNetwork } from "../testing/fake-network";
import { ORIGIN, withGitHubSignIn } from "../testing/sign-in";

let network: FakeNetwork;

beforeEach(() => {
  network = createFakeNetwork();
  vi.stubGlobal("fetch", network.fetch);
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** A working instance: GitHub sign-in, an allowlist and a strong key. */
function createWorkingEnv(): FakeEnv {
  return withGitHubSignIn(createFakeEnv());
}

async function readSetup(env: Env): Promise<SetupState> {
  const response = await worker.fetch(new Request(`${ORIGIN}/api/setup`), env, createFakeContext());
  return (await response.json()) as SetupState;
}

async function readBootstrapProblems(env: Env): Promise<ConfigurationProblem[]> {
  const call = await createSignedInCaller(env, network);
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
  { name: "an empty allowlist", change: (env) => (env.ALLOWED_EMAILS = ""), variable: "ALLOWED_EMAILS", severity: "blocking", value: null },
  {
    name: "an allowlist separated by semicolons",
    change: (env) => (env.ALLOWED_EMAILS = "owner@example.com;friend@example.com"),
    variable: "ALLOWED_EMAILS",
    severity: "blocking",
    value: "friend@example.com",
  },
  {
    name: "an allowlist separated by new lines",
    change: (env) => (env.ALLOWED_EMAILS = "owner@example.com\nfriend@example.com"),
    variable: "ALLOWED_EMAILS",
    severity: "blocking",
    value: "friend@example.com",
  },
  {
    name: "an allowlist entry that isn't an email address",
    change: (env) => (env.ALLOWED_EMAILS = "owner@example.com, friend-at-example"),
    variable: "ALLOWED_EMAILS",
    severity: "blocking",
    value: "friend-at-example",
  },
  { name: "a missing key", change: (env) => (env.ENCRYPTION_KEY = ""), variable: "ENCRYPTION_KEY", severity: "blocking", value: null },
  { name: "a short key on a fresh instance", change: (env) => (env.ENCRYPTION_KEY = "password"), variable: "ENCRYPTION_KEY", severity: "blocking", value: "password" },
  { name: "a GitHub id without its secret", change: (env) => delete env.AUTH_GITHUB_SECRET, variable: "AUTH_GITHUB_SECRET", severity: "blocking", value: "gh-client" },
  { name: "a GitHub secret without its id", change: (env) => delete env.AUTH_GITHUB_ID, variable: "AUTH_GITHUB_ID", severity: "blocking", value: "gh-secret" },
  { name: "a Google id without its secret", change: (env) => Object.assign(env, { AUTH_GOOGLE_ID: "google-client" }), variable: "AUTH_GOOGLE_SECRET", severity: "warning", value: "google-client" },
  {
    name: "no sign-in app at all",
    change: (env) => {
      delete env.AUTH_GITHUB_ID;
      delete env.AUTH_GITHUB_SECRET;
    },
    variable: "AUTH_GITHUB_* or AUTH_GOOGLE_*",
    severity: "blocking",
    value: null,
  },
  { name: "EMAIL_FROM without the EMAIL binding", change: (env) => (env.EMAIL_FROM = "alerts@example.com"), variable: "EMAIL", severity: "warning", value: "alerts@example.com" },
  { name: "the EMAIL binding without EMAIL_FROM", change: (env) => (env.EMAIL = {} as SendEmail), variable: "EMAIL_FROM", severity: "warning", value: null },
  {
    name: "an EMAIL_FROM that isn't an email address",
    change: (env) => Object.assign(env, { EMAIL: {} as SendEmail, EMAIL_FROM: "alerts-at-example" }),
    variable: "EMAIL_FROM",
    severity: "warning",
    value: "alerts-at-example",
  },
  {
    name: "a NOTIFY_EMAILS entry that isn't an email address",
    change: (env) => (env.NOTIFY_EMAILS = "owner@example.com, ops-at-example"),
    variable: "NOTIFY_EMAILS",
    severity: "warning",
    value: "ops-at-example",
  },
  {
    name: "NOTIFY_EMAILS separated by semicolons",
    change: (env) => (env.NOTIFY_EMAILS = "owner@example.com;ops@example.com"),
    variable: "NOTIFY_EMAILS",
    severity: "warning",
    value: "ops@example.com",
  },
  ...(["DB", "MEDIA", "OAUTH_KV", "DELIVERY", "ACCOUNT", "ASSETS"] as const).map(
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

  it("keeps sign-in off while a blocking problem remains", async () => {
    const env = createWorkingEnv();
    env.ALLOWED_EMAILS = "owner@example.com;friend@example.com";

    const setup = await readSetup(env);
    const start = await worker.fetch(new Request(`${ORIGIN}/auth/github/start`), env, createFakeContext());

    expect(setup.isSignInConfigured).toBe(false);
    expect(start.headers.get("location")).toBe("/");
  });

  it("reports nothing for a working instance", async () => {
    const env = createWorkingEnv();

    expect(await readSetup(env)).toMatchObject({ isSignInConfigured: true, configurationProblems: [] });
    expect(await readBootstrapProblems(env)).toEqual([]);
  });
});

describe("a weak ENCRYPTION_KEY", () => {
  it("is blocking on a fresh instance", async () => {
    const env = createWorkingEnv();
    env.ENCRYPTION_KEY = "short-key";

    const setup = await readSetup(env);

    expect(setup.isSignInConfigured).toBe(false);
    expect(setup.configurationProblems).toEqual([expect.objectContaining({ variable: "ENCRYPTION_KEY", severity: "blocking" })]);
  });

  it("warns about a MEDIA_STORAGE_LIMIT_GB that isn't a positive number, or that goes past R2's free 10 GB", async () => {
    for (const [value, code] of [["abc", "media_storage_limit_invalid"], ["0", "media_storage_limit_invalid"], ["-1", "media_storage_limit_invalid"], ["12", "media_storage_limit_above_free_tier"]] as const) {
      const env = createWorkingEnv();
      env.MEDIA_STORAGE_LIMIT_GB = value;

      const problems = await readBootstrapProblems(env);

      expect(problems).toEqual([expect.objectContaining({ code, variable: "MEDIA_STORAGE_LIMIT_GB", severity: "warning" })]);
      expect(JSON.stringify(problems)).not.toContain(`"${value}"`);
    }
  });

  it("lets a fresh deploy start with no ALLOWED_EMAILS or ENCRYPTION_KEY: locked, with both named and a key offered", async () => {
    const env = createFakeEnv();
    Object.assign(env, { ALLOWED_EMAILS: undefined, ENCRYPTION_KEY: undefined });

    const setup = await readSetup(env);
    const session = await worker.fetch(new Request(`${ORIGIN}/api/session`), env, createFakeContext());
    const signIn = await worker.fetch(new Request(`${ORIGIN}/auth/github/start`, { redirect: "manual" }), env, createFakeContext());

    expect(setup.isSignInConfigured).toBe(false);
    expect(setup.needsEncryptionKey).toBe(true);
    expect(setup.configurationProblems.map((problem) => problem.code)).toEqual(
      expect.arrayContaining(["allowlist_missing", "encryption_key_missing", "sign_in_app_missing"]),
    );
    expect(await session.json()).toMatchObject({ isSignedIn: false });
    expect(signIn.headers.get("location")).toBe("/");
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

    expect(setup.isSignInConfigured).toBe(true);
    expect(problems).toEqual([expect.objectContaining({ variable: "ENCRYPTION_KEY", severity: "warning" })]);
    expect(problems[0]?.fix).toMatch(/reconnect/i);
  });
});

describe("privacy", () => {
  it("shows warnings to signed-in users only, never on the public setup response", async () => {
    const env = createWorkingEnv();
    env.ENCRYPTION_KEY = "short-key";
    await seedAccountFromOlderVersion(env);
    env.NOTIFY_EMAILS = "ops-at-example";

    const setup = await readSetup(env);
    const problems = await readBootstrapProblems(env);

    expect(setup.configurationProblems).toEqual([]);
    expect(problems.map((p) => p.variable).sort()).toEqual(["ENCRYPTION_KEY", "NOTIFY_EMAILS"]);
  });
});
