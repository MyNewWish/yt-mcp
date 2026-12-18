// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// Connectors and Accounts through the Worker (spec, seam 1), with YouTube as the Connector.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AccountSummary, ConnectorDetail, ConnectorSummary } from "../../shared/api";
import worker from "../index";
import { createFakeContext, createFakeEnv, type FakeD1 } from "../testing/fake-env";
import { createFakeNetwork, type FakeNetwork } from "../testing/fake-network";
import { createFakeYouTube, YOUTUBE_TOKEN, type FakeYouTube } from "../testing/fake-youtube";
import { ORIGIN, signIn, withGitHubSignIn } from "../testing/sign-in";
import type { Env } from "../env";

const CLIENT_SECRET = "GOCSPX-secret";

let network: FakeNetwork;
let env: Env & { DB: FakeD1 };
let cookie: string;
let youtube: FakeYouTube;

beforeEach(async () => {
  network = createFakeNetwork();
  vi.stubGlobal("fetch", network.fetch);
  env = withGitHubSignIn(createFakeEnv());
  cookie = (await signIn(env, network, { provider: "github", email: "owner@example.com" })).cookie;
  youtube = createFakeYouTube();
  for (const [route, handler] of Object.entries(youtube.routes)) network.on(route, handler);
});
afterEach(() => vi.unstubAllGlobals());

async function call(method: string, path: string, body?: unknown): Promise<Response> {
  const headers: Record<string, string> = { cookie, origin: ORIGIN };
  if (body !== undefined) headers["content-type"] = "application/json";
  return worker.fetch(new Request(`${ORIGIN}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), env, createFakeContext());
}

async function saveApp(values: Record<string, string> = { clientId: "123-abc.apps.googleusercontent.com", clientSecret: CLIENT_SECRET }): Promise<Response> {
  return call("PUT", "/api/connectors/youtube/app", { values });
}

/** Signs in to Google once; returns where the callback sent the browser. */
async function connectYouTube(): Promise<Response> {
  const { redirectUrl } = (await (await call("POST", "/api/connectors/youtube/connect", {})).json()) as { redirectUrl: string };
  return call("GET", `/oauth/youtube/callback?code=c&state=${new URL(redirectUrl).searchParams.get("state")}`);
}

async function listAccounts(): Promise<AccountSummary[]> {
  return (await (await call("GET", "/api/accounts")).json()) as AccountSummary[];
}

describe("Connectors", () => {
  it("lists YouTube as needing its Google Cloud app first", async () => {
    const connectors = (await (await call("GET", "/api/connectors")).json()) as ConnectorSummary[];

    expect(connectors.map((p) => p.id)).toEqual(["youtube"]);
    expect(connectors[0]).toMatchObject({ name: "YouTube", isAppConfigured: false, accountCount: 0, setupUrl: "/connectors/youtube" });
  });

  it("gives the wizard everything about a Connector", async () => {
    const detail = (await (await call("GET", "/api/connectors/youtube")).json()) as ConnectorDetail;

    expect(detail).toMatchObject({ connectKind: "oauth", callbackUrl: `${ORIGIN}/oauth/youtube/callback`, savedSecretKeys: [], appValues: {} });
    expect(detail.appFields.map((f) => f.key)).toEqual(["clientId", "clientSecret", "publishingStatus"]);
    expect(detail.guide.steps.map((s) => s.title)).toEqual(["Create a Google Cloud project", "Set up the consent screen", "Testing or In production", "Create the OAuth client"]);
    expect(detail.optionsSchema).toMatchObject({ type: "object" });
  });

  it("checks the app's fields before saving them", async () => {
    const bad = await saveApp({ clientId: "not-a-google-id", clientSecret: CLIENT_SECRET });
    const missing = await saveApp({ clientId: "123-abc.apps.googleusercontent.com" });

    expect(await bad.json()).toMatchObject({ error: { code: "validation", field: "values.clientId" } });
    expect(await missing.json()).toMatchObject({ error: { code: "validation", field: "values.clientSecret" } });
  });

  it("answers not_found for a Connector that doesn't exist", async () => {
    const response = await call("GET", "/api/connectors/myspace");

    expect(response.status).toBe(404);
  });
});

describe("Accounts", () => {
  beforeEach(async () => {
    await saveApp();
  });

  it("connects every channel one Google sign-in manages, each labelled with its handle at first", async () => {
    await connectYouTube();
    const accounts = await listAccounts();
    const connectors = (await (await call("GET", "/api/connectors")).json()) as ConnectorSummary[];

    expect(accounts.map((a) => [a.connectorId, a.label, a.platformUserId, a.status]).sort()).toEqual([
      ["youtube", "crumbshots", "UC_crumb", "active"],
      ["youtube", "ryeandco", "UC_rye", "active"],
    ]);
    expect(connectors[0]?.accountCount).toBe(2);
  });

  it("updates the login when the same channel connects again, keeping its label", async () => {
    await connectYouTube();
    const rye = (await listAccounts()).find((a) => a.platformUserId === "UC_rye")!;
    await call("PATCH", `/api/accounts/${rye.id}`, { label: "Personal" });

    await connectYouTube();
    const labels = (await listAccounts()).map((a) => a.label).sort();

    expect(labels).toEqual(["Personal", "crumbshots"]);
  });

  it("connects nothing when Google refuses the code", async () => {
    network.on(YOUTUBE_TOKEN, () => Response.json({ error: "invalid_grant", error_description: "Bad code." }, { status: 400 }));

    await connectYouTube();

    expect(await listAccounts()).toEqual([]);
  });

  it("stores logins encrypted: no token or app secret appears in the database", async () => {
    await connectYouTube();

    const dump = JSON.stringify([env.DB.rows("SELECT * FROM accounts"), env.DB.rows("SELECT * FROM provider_apps")]);

    expect(dump).not.toContain("ya29.");
    expect(dump).not.toContain("1//refresh");
    expect(dump).not.toContain(CLIENT_SECRET);
    expect(dump).toContain("UC_rye");
  });

  it("renames and disconnects an account", async () => {
    await connectYouTube();
    const id = (await listAccounts())[0]!.id;

    const renamed = (await (await call("PATCH", `/api/accounts/${id}`, { label: "  Studio  " })).json()) as AccountSummary;
    const blank = await call("PATCH", `/api/accounts/${id}`, { label: " " });
    const removed = await call("DELETE", `/api/accounts/${id}`);
    const list = await listAccounts();

    expect(renamed.label).toBe("Studio");
    expect(blank.status).toBe(400);
    expect(removed.status).toBe(204);
    expect(list).toHaveLength(1);
  });

  it("answers not_found for an account that doesn't exist", async () => {
    expect((await call("PATCH", "/api/accounts/acc_nope", { label: "x" })).status).toBe(404);
    expect((await call("DELETE", "/api/accounts/acc_nope")).status).toBe(404);
  });

  it("includes Connectors and Accounts in the bootstrap", async () => {
    await connectYouTube();

    const bootstrap = await (await call("GET", "/api/bootstrap")).json();

    expect(bootstrap).toMatchObject({ connectors: [expect.objectContaining({ id: "youtube", accountCount: 2 })], accounts: expect.arrayContaining([expect.objectContaining({ label: "ryeandco" })]) });
  });
});
