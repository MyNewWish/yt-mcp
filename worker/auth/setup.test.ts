// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// First-run setup through the Worker (seam 1): it is guarded by a code that only the log shows, saves
// the Google client (as the YouTube Connector App), the allowed emails and an optional GitHub client.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiError, ConnectorDetail, SetupState } from "../../shared/api";
import { prepareDataFolder } from "../node/node-app";
import { createDashboardCaller, ORIGIN, type ApiCaller } from "../testing/api-client";
import { createFakeEnv, type FakeEnv } from "../testing/fake-env";

const GOOGLE = { clientId: "123.apps.googleusercontent.com", clientSecret: "google-secret" };
const GITHUB = { clientId: "Iv1.github", clientSecret: "github-secret" };

let env: FakeEnv;
let call: ApiCaller;
let logs: string[];

beforeEach(() => {
  env = createFakeEnv();
  call = createDashboardCaller(env);
  logs = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => void logs.push(args.join(" ")));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function readSetup(): Promise<SetupState> {
  return (await call<SetupState>("GET", "/api/setup")).body;
}

/** The code the log printed last. */
function readLoggedCode(): string {
  const line = logs.findLast((l) => /setup code/i.test(l));
  return /setup code[^A-Z0-9]*([A-Z0-9]{8})/i.exec(line ?? "")![1]!;
}

/** The allowed emails as saved; the API never shows them before sign-in. */
function readAllowedEmails(): string[] {
  const [row] = env.DB.rows<{ value: string }>("SELECT value FROM settings WHERE key = 'allowed_emails'");
  return row ? (JSON.parse(row.value) as string[]) : [];
}

function saveSetup(body: Record<string, unknown>) {
  return call<ApiError>("PUT", "/api/setup", { google: GOOGLE, allowedEmails: ["owner@example.com"], ...body });
}

describe("while setup is open", () => {
  it("logs a code on the first request and shows the redirect URIs to add", async () => {
    const setup = await readSetup();

    expect(setup.setup).toEqual({
      isOpen: true,
      redirectUris: {
        youtube: `${ORIGIN}/oauth/youtube/callback`,
        google: `${ORIGIN}/auth/google/callback`,
        github: `${ORIGIN}/auth/github/callback`,
      },
    });
    expect(readLoggedCode()).toMatch(/^[A-Z0-9]{8}$/);
    expect(JSON.stringify(setup)).not.toContain(readLoggedCode());
  });

  it("logs the same code again each time the setup page loads, so a restarted log still shows it", async () => {
    await readSetup();
    const first = readLoggedCode();
    logs = [];

    await readSetup();

    expect(readLoggedCode()).toBe(first);
  });

  it("refuses a missing or wrong code and saves nothing", async () => {
    await readSetup();

    const missing = await saveSetup({});
    const wrong = await saveSetup({ code: "WRONG123" });
    const youtube = await call<ConnectorDetail>("GET", "/api/connectors/youtube");

    expect(missing.status).toBe(403);
    expect(wrong.status).toBe(403);
    expect(wrong.body.error.message).toMatch(/docker compose logs/);
    expect(youtube.body.isAppConfigured).toBe(false);
  });

  it("checks a code without saving, so the page can ask for it first", async () => {
    await readSetup();

    const wrong = await call("POST", "/api/setup/check", { code: "WRONG123" });
    const right = await call("POST", "/api/setup/check", { code: readLoggedCode().toLowerCase() });

    expect(wrong.status).toBe(403);
    expect(right.status).toBe(204);
  });

  it("refuses even the right code after 10 wrong ones in an hour, then accepts it an hour later", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await readSetup();
    for (let i = 0; i < 10; i++) await saveSetup({ code: `WRONG00${i}`.slice(0, 8) });

    const locked = await saveSetup({ code: readLoggedCode() });
    vi.setSystemTime(Date.now() + 61 * 60_000);
    const later = await saveSetup({ code: readLoggedCode() });

    expect(locked.status).toBe(429);
    expect(later.status).toBe(204);
  });

  it("saves the Google client as the YouTube Connector App, the allowed emails and the GitHub client", async () => {
    await readSetup();

    const saved = await saveSetup({ code: readLoggedCode(), allowedEmails: ["Owner@Example.com", " friend@example.com "], github: GITHUB });
    const youtube = await call<ConnectorDetail>("GET", "/api/connectors/youtube");
    const setup = await readSetup();

    expect(saved.status).toBe(204);
    expect(youtube.body.isAppConfigured).toBe(true);
    expect(youtube.body.appValues.clientId).toBe(GOOGLE.clientId);
    expect(setup.signInProviders).toEqual(["google", "github"]);
    expect(readAllowedEmails()).toEqual(["owner@example.com", "friend@example.com"]);
    expect(JSON.stringify(env.DB.rows("SELECT value FROM settings"))).not.toContain(GITHUB.clientSecret);
  });

  it("asks for at least one email and the Google client", async () => {
    await readSetup();

    const noEmail = await saveSetup({ code: readLoggedCode(), allowedEmails: [] });
    const badEmail = await saveSetup({ code: readLoggedCode(), allowedEmails: ["not-an-email"] });
    const noGoogle = await saveSetup({ code: readLoggedCode(), google: { clientId: "", clientSecret: "x" } });

    expect([noEmail.status, badEmail.status, noGoogle.status]).toEqual([400, 400, 400]);
    expect(noEmail.body.error.field).toBe("allowedEmails");
    expect(noGoogle.body.error.field).toBe("google.clientId");
  });
});

describe("YT_MCP_SETUP=1", () => {
  it("makes a new code and keeps what was saved", async () => {
    await readSetup();
    const first = readLoggedCode();
    await saveSetup({ code: first });

    env.YT_MCP_SETUP = "1";
    await prepareDataFolder(env, ORIGIN); // a restart
    const reopened = await readSetup();

    expect(reopened.setup.isOpen).toBe(true);
    expect(readLoggedCode()).not.toBe(first);
    expect(readAllowedEmails()).toEqual(["owner@example.com"]);
  });
});
