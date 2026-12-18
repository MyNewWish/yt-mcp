// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// Providers and Accounts through the Worker (spec, seam 1), with Bluesky as the example Provider.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AccountSummary, ProviderDetail, ProviderSummary } from "../../shared/api";
import worker from "../index";
import { createFakeContext, createFakeEnv, type FakeD1 } from "../testing/fake-env";
import { createFakeNetwork, type FakeNetwork } from "../testing/fake-network";
import { ORIGIN, signIn, withGitHubSignIn } from "../testing/sign-in";
import type { Env } from "../env";

const PDS = "https://bsky.social";

let network: FakeNetwork;
let env: Env & { DB: FakeD1 };
let cookie: string;

/** Bluesky answers createSession for any handle, as the DID `did:plc:<handle's first part>`. */
function answerBlueskyLogins() {
  network.on(`POST ${PDS}/xrpc/com.atproto.server.createSession`, async (request) => {
    const { identifier, password } = (await request.json()) as { identifier: string; password: string };
    if (password !== "good-app-password") return Response.json({ error: "AuthenticationRequired", message: "Invalid identifier or password" }, { status: 401 });
    const name = identifier.split(".")[0];
    return Response.json({ accessJwt: "a.e30.s", refreshJwt: "r.e30.s", did: `did:plc:${name}`, handle: identifier });
  });
  network.on(`GET ${PDS}/xrpc/app.bsky.actor.getProfile`, () => Response.json({ displayName: "Someone", avatar: "https://cdn.bsky.app/a.jpg" }));
}

beforeEach(async () => {
  network = createFakeNetwork();
  vi.stubGlobal("fetch", network.fetch);
  env = withGitHubSignIn(createFakeEnv());
  cookie = (await signIn(env, network, { provider: "github", email: "owner@example.com" })).cookie;
  answerBlueskyLogins();
});
afterEach(() => vi.unstubAllGlobals());

async function call(method: string, path: string, body?: unknown): Promise<Response> {
  const headers: Record<string, string> = { cookie, origin: ORIGIN };
  if (body !== undefined) headers["content-type"] = "application/json";
  return worker.fetch(new Request(`${ORIGIN}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), env, createFakeContext());
}

async function connectBluesky(handle: string): Promise<Response> {
  return call("POST", "/api/providers/bluesky/connect", { values: { identifier: handle, appPassword: "good-app-password" } });
}

describe("Providers", () => {
  it("lists Bluesky as ready to connect, with no developer app needed", async () => {
    const providers = (await (await call("GET", "/api/providers")).json()) as ProviderSummary[];

    expect(providers.find((p) => p.id === "bluesky")).toMatchObject({
      name: "Bluesky",
      isAppConfigured: true,
      accountCount: 0,
      setupUrl: "/providers/bluesky",
      content: { maxChars: 300, charCount: "graphemes" },
    });
  });

  it("gives the wizard everything about a Provider", async () => {
    const detail = (await (await call("GET", "/api/providers/bluesky")).json()) as ProviderDetail;

    expect(detail).toMatchObject({ connectKind: "credentials", callbackUrl: null, appFields: [], savedSecretKeys: [], appValues: {} });
    expect(detail.guide.steps.map((s) => s.title)).toEqual(["Create an app password"]);
    expect(detail.credentialFields.map((f) => f.key)).toEqual(["identifier", "appPassword", "service"]);
    expect(detail.optionsSchema).toMatchObject({ type: "object" });
  });

  it("answers not_found for a Provider that doesn't exist", async () => {
    const response = await call("GET", "/api/providers/myspace");

    expect(response.status).toBe(404);
  });
});

describe("Accounts", () => {
  it("connects two Bluesky accounts, each labelled with its handle at first", async () => {
    const first = (await (await connectBluesky("ana.bsky.social")).json()) as { accounts: AccountSummary[] };
    await connectBluesky("studio.bsky.social");
    const accounts = (await (await call("GET", "/api/accounts")).json()) as AccountSummary[];
    const providers = (await (await call("GET", "/api/providers")).json()) as ProviderSummary[];

    expect(first.accounts).toHaveLength(1);
    expect(accounts.map((a) => [a.providerId, a.label, a.platformUserId, a.status])).toEqual([
      ["bluesky", "ana.bsky.social", "did:plc:ana", "active"],
      ["bluesky", "studio.bsky.social", "did:plc:studio", "active"],
    ]);
    expect(accounts[0]?.reconnectInDays).toBeNull();
    // Bluesky's hourly and daily limits, untouched.
    expect(accounts[0]?.budgets.map((b) => [b.limit, b.remainingCount, b.source])).toEqual([
      [1666, 1666, "declared"],
      [11_666, 11_666, "declared"],
    ]);
    expect(providers.find((p) => p.id === "bluesky")?.accountCount).toBe(2);
  });

  it("updates the login when the same account connects again, keeping its label", async () => {
    const { accounts } = (await (await connectBluesky("ana.bsky.social")).json()) as { accounts: AccountSummary[] };
    await call("PATCH", `/api/accounts/${accounts[0]!.id}`, { label: "Personal" });

    await connectBluesky("ana.bsky.social");
    const list = (await (await call("GET", "/api/accounts")).json()) as AccountSummary[];

    expect(list.map((a) => a.label)).toEqual(["Personal"]);
  });

  it("explains a wrong app password without connecting anything", async () => {
    const response = await call("POST", "/api/providers/bluesky/connect", { values: { identifier: "ana.bsky.social", appPassword: "wrong" } });
    const list = (await (await call("GET", "/api/accounts")).json()) as AccountSummary[];

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "validation", message: expect.stringContaining("rejected the handle or app password") } });
    expect(list).toEqual([]);
  });

  it("asks for required fields and checks their pattern before calling the network", async () => {
    const missing = await call("POST", "/api/providers/bluesky/connect", { values: { identifier: "ana.bsky.social" } });
    const badPds = await call("POST", "/api/providers/bluesky/connect", {
      values: { identifier: "ana.bsky.social", appPassword: "good-app-password", service: "http://insecure.example" },
    });

    expect(await missing.json()).toMatchObject({ error: { code: "validation", field: "values.appPassword" } });
    expect(await badPds.json()).toMatchObject({ error: { code: "validation", field: "values.service" } });
    expect(network.requests.filter((r) => r.url.host === "bsky.social")).toEqual([]);
  });

  it("stores logins encrypted: the app password never appears in the database", async () => {
    await connectBluesky("ana.bsky.social");

    const dump = JSON.stringify(env.DB.rows("SELECT * FROM accounts"));

    expect(dump).not.toContain("good-app-password");
    expect(dump).toContain("did:plc:ana");
  });

  it("renames and disconnects an account", async () => {
    const { accounts } = (await (await connectBluesky("ana.bsky.social")).json()) as { accounts: AccountSummary[] };
    const id = accounts[0]!.id;

    const renamed = (await (await call("PATCH", `/api/accounts/${id}`, { label: "  Studio  " })).json()) as AccountSummary;
    const blank = await call("PATCH", `/api/accounts/${id}`, { label: " " });
    const removed = await call("DELETE", `/api/accounts/${id}`);
    const list = (await (await call("GET", "/api/accounts")).json()) as AccountSummary[];

    expect(renamed.label).toBe("Studio");
    expect(blank.status).toBe(400);
    expect(removed.status).toBe(204);
    expect(list).toEqual([]);
  });

  it("answers not_found for an account that doesn't exist", async () => {
    expect((await call("PATCH", "/api/accounts/acc_nope", { label: "x" })).status).toBe(404);
    expect((await call("DELETE", "/api/accounts/acc_nope")).status).toBe(404);
  });

  it("gives the composer Bluesky's hints for an account", async () => {
    const { accounts } = (await (await connectBluesky("ana.bsky.social")).json()) as { accounts: AccountSummary[] };

    const hints = await (await call("GET", `/api/accounts/${accounts[0]!.id}/composer-hints`)).json();

    expect(hints).toEqual({ notices: [], choicesByOption: {}, disabledOptions: [], maxVideoDurationMs: 180_000 });
  });

  it("includes Providers and Accounts in the bootstrap", async () => {
    await connectBluesky("ana.bsky.social");

    const bootstrap = await (await call("GET", "/api/bootstrap")).json();

    expect(bootstrap).toMatchObject({ providers: expect.arrayContaining([expect.objectContaining({ id: "bluesky", accountCount: 1 })]), accounts: [expect.objectContaining({ label: "ana.bsky.social" })] });
  });
});
