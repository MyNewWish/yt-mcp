// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// Dashboard sign-in with Google or GitHub, sessions, the allowlist and closing setup, through the Worker (seam 1).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActivityEntry, ApiError, ApiRoute, Bootstrap, Page, SetupState, Settings } from "../../shared/api";
import { prepareDataFolder } from "../node/node-app";
import { ORIGIN } from "../testing/api-client";
import { fetchApp, createFakeEnv, type FakeEnv } from "../testing/fake-env";
import { createFakeNetwork, type FakeNetwork } from "../testing/fake-network";
import { runUpkeep } from "../testing/run-upkeep";
import { completeSetup, createSignedInCaller, GITHUB_CLIENT, GOOGLE_CLIENT, signIn } from "../testing/sign-in";

const DAY_MS = 86_400_000;

let network: FakeNetwork;
let env: FakeEnv;

beforeEach(() => {
  network = createFakeNetwork();
  vi.stubGlobal("fetch", network.fetch);
  env = createFakeEnv();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function send(path: string, init: RequestInit = {}): Promise<Response> {
  return fetchApp(new Request(`${ORIGIN}${path}`, { redirect: "manual", ...init }), env);
}

async function readSetup(): Promise<SetupState> {
  vi.spyOn(console, "log").mockImplementation(() => {});
  return (await (await send("/api/setup")).json()) as SetupState;
}

/** The setup code as stored; the log prints the same. */
function readStoredCode(): string | undefined {
  return env.DB.rows<{ value: string }>("SELECT value FROM settings WHERE key = 'setup_code'")[0]?.value;
}

/** Signs in and returns a caller with that session. */
async function signInAs(email: string, provider: "google" | "github" = "google") {
  const { cookie } = await signIn(env, network, { provider, email });
  return createSignedInCaller(env, cookie);
}

describe("before setup is saved", () => {
  it("offers no way to sign in, and starting one goes back home without calling out", async () => {
    const setup = await readSetup();
    const start = await send("/auth/google/start");

    expect(setup.signInProviders).toEqual([]);
    expect(start.headers.get("location")).toBe("/");
    expect(network.requests).toEqual([]);
  });
});

describe("signing in", () => {
  beforeEach(() => completeSetup(env));

  it("sends the browser to Google with the YouTube app's client, openid email only, a state and an S256 PKCE challenge", async () => {
    const response = await send("/auth/google/start");
    const location = new URL(response.headers.get("location") ?? "");

    expect(response.status).toBe(302);
    expect(location.origin + location.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(location.searchParams.get("client_id")).toBe(GOOGLE_CLIENT.clientId);
    expect(location.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/auth/google/callback`);
    expect(location.searchParams.get("scope")).toBe("openid email");
    expect(location.searchParams.get("code_challenge_method")).toBe("S256");
    expect(location.searchParams.get("state")).toMatch(/^[\w-]{40,}$/);
  });

  it("admits an allowed, verified Google email, whatever its letter case, with a plain HttpOnly cookie on http", async () => {
    const { response, cookie } = await signIn(env, network, { provider: "google", email: "Owner@Example.COM" });
    const bootstrap = await createSignedInCaller(env, cookie)<Bootstrap>("GET", "/api/bootstrap");

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/");
    expect(response.headers.get("set-cookie")).toMatch(/^yt_mcp_session=[^;]+; Max-Age=2592000; Path=\/; HttpOnly; SameSite=Lax$/);
    expect(bootstrap.status).toBe(200);
    expect(bootstrap.body.user).toEqual({ email: "owner@example.com" });
  });

  it("sets a Secure __Host- cookie when the origin is https", async () => {
    const { response } = await signIn(env, network, { provider: "google", email: "owner@example.com", origin: "https://localhost" });

    expect(response.headers.get("set-cookie")).toMatch(/^__Host-yt_mcp_session=[^;]+;.*HttpOnly; Secure; SameSite=Lax/);
  });

  it("offers GitHub once its app is saved in Settings, and admits an allowed GitHub email", async () => {
    const owner = await signInAs("owner@example.com");
    const before = await send("/auth/github/start");

    const saved = await owner<Settings>("PATCH", "/api/settings", { github: GITHUB_CLIENT });
    const setup = await readSetup();
    const { response, cookie } = await signIn(env, network, { provider: "github", email: "owner@example.com" });
    const bootstrap = await createSignedInCaller(env, cookie)("GET", "/api/bootstrap");

    expect(before.headers.get("location")).toBe("/");
    expect(saved.body.githubClientId).toBe(GITHUB_CLIENT.clientId);
    expect(setup.signInProviders).toEqual(["google", "github"]);
    expect(response.headers.get("location")).toBe("/");
    expect(bootstrap.status).toBe(200);
  });

  it("refuses an email that isn't allowed, with no cookie", async () => {
    const { response } = await signIn(env, network, { provider: "google", email: "stranger@example.com" });

    expect(response.headers.get("location")).toBe("/sign-in?error=not_allowed");
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("refuses an allowed email Google hasn't verified", async () => {
    const { response } = await signIn(env, network, { provider: "google", email: "owner@example.com", isVerified: false });

    expect(response.headers.get("location")).toBe("/sign-in?error=not_verified");
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("uses each sign-in state once", async () => {
    const { state } = await signIn(env, network, { provider: "google", email: "owner@example.com" });

    const replay = await send(`/auth/google/callback?code=again&state=${state}`);

    expect(replay.headers.get("location")).toBe("/sign-in?error=expired");
    expect(replay.headers.get("set-cookie")).toBeNull();
  });

  it("returns to the page that asked for sign-in, but never to another site", async () => {
    const local = await signIn(env, network, { provider: "google", email: "owner@example.com", returnTo: "/posts?status=failed" });
    const foreign = await signIn(env, network, { provider: "google", email: "owner@example.com", returnTo: "//evil.example/x" });

    expect(local.response.headers.get("location")).toBe("/posts?status=failed");
    expect(foreign.response.headers.get("location")).toBe("/");
  });

  it("records the sign-in in the Activity under the email", async () => {
    const owner = await signInAs("owner@example.com");

    const { items } = (await owner<Page<ActivityEntry>>("GET", "/api/activity")).body;

    expect(items).toEqual([expect.objectContaining({ action: "sign_in", email: "owner@example.com", via: "dashboard", detail: { signInProvider: "google" } })]);
  });
});

describe("when Google or GitHub turns sign-in down", () => {
  beforeEach(async () => {
    await completeSetup(env, { hasGitHub: true });
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  /** Starts sign-in, then comes back to the callback with the query Google or GitHub added. */
  async function returnFrom(provider: "google" | "github", query: string): Promise<Response> {
    const start = await send(`/auth/${provider}/start`);
    const state = new URL(start.headers.get("location") ?? "").searchParams.get("state") ?? "";
    return send(`/auth/${provider}/callback?state=${state}&${query}`);
  }

  it("says Google rejected the sign-in app when its client is wrong", async () => {
    network.on("POST https://oauth2.googleapis.com/token", () => Response.json({ error: "invalid_client" }, { status: 401 }));

    const response = await returnFrom("google", "code=the-code");

    expect(response.headers.get("location")).toBe("/sign-in?error=app_rejected&provider=google");
  });

  it("says GitHub rejected the sign-in app when it sends back redirect_uri_mismatch", async () => {
    const response = await returnFrom("github", "error=redirect_uri_mismatch");

    expect(response.headers.get("location")).toBe("/sign-in?error=app_rejected&provider=github");
    expect(network.requests).toEqual([]);
  });

  it("says sign-in was cancelled, or to try again when Google can't answer", async () => {
    const cancelled = await returnFrom("google", "error=access_denied");
    network.on("POST https://oauth2.googleapis.com/token", () => new Response("Service Unavailable", { status: 503 }));
    const failed = await returnFrom("google", "code=the-code");

    expect(cancelled.headers.get("location")).toBe("/sign-in?error=denied");
    expect(failed.headers.get("location")).toBe("/sign-in?error=failed");
  });
});

/** Every dashboard route, with a placeholder for each path parameter. */
const DASHBOARD_ROUTES = [
  "GET /api/bootstrap",
  "GET /api/connectors",
  "GET /api/connectors/:connectorId",
  "PUT /api/connectors/:connectorId/app",
  "DELETE /api/connectors/:connectorId/app",
  "POST /api/connectors/:connectorId/connect",
  "GET /api/channels",
  "PATCH /api/channels/:channelId",
  "GET /api/connections",
  "DELETE /api/connections/:connectionId",
  "GET /api/posts",
  "GET /api/posts/:postId",
  "DELETE /api/posts/:postId",
  "POST /api/posts/:postId/retry",
  "DELETE /api/posts/:postId/media",
  "POST /api/media",
  "PUT /api/media/:mediaId/thumbnail",
  "GET /api/notifications",
  "POST /api/notifications/mark-read",
  "GET /api/activity",
  "GET /api/settings",
  "PATCH /api/settings",
] as const satisfies readonly ApiRoute[];

describe("sessions", () => {
  beforeEach(() => completeSetup(env, { allowedEmails: ["owner@example.com", "friend@example.com"] }));

  it.each(DASHBOARD_ROUTES)("answers %s with 401 without a session", async (route) => {
    const [method, path] = route.split(" ") as [string, string];

    const response = await send(path.replace(/:\w+/g, "youtube"), { method, headers: { origin: ORIGIN, "content-type": "application/json" }, body: method === "GET" ? undefined : "{}" });

    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ error: { code: "unauthenticated" } });
  });

  it("answers 401 for a cookie that names no session", async () => {
    const response = await send("/api/bootstrap", { headers: { cookie: "yt_mcp_session=made-up" } });

    expect(response.status).toBe(401);
  });

  it("ends a session after 30 days", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const owner = await signInAs("owner@example.com");

    vi.setSystemTime(Date.now() + 30 * DAY_MS - 60_000);
    const before = await owner("GET", "/api/bootstrap");
    vi.setSystemTime(Date.now() + 60_000);
    const after = await owner("GET", "/api/bootstrap");

    expect(before.status).toBe(200);
    expect(after.status).toBe(401);
  });

  it("has its expired session removed by housekeeping", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await signInAs("owner@example.com");
    const countSessions = () => env.DB.rows<{ count: number }>("SELECT count(*) AS count FROM sessions")[0]!.count;
    const before = countSessions();

    vi.setSystemTime(Date.now() + 30 * DAY_MS + 60_000);
    await runUpkeep(env);

    expect(before).toBe(1);
    expect(countSessions()).toBe(0);
  });

  it("ends the session on sign-out, so the same cookie stops working", async () => {
    const owner = await signInAs("owner@example.com");

    const signOut = await owner("POST", "/auth/sign-out");
    const after = await owner("GET", "/api/bootstrap");
    const friend = await signInAs("friend@example.com");
    const { items } = (await friend<Page<ActivityEntry>>("GET", "/api/activity")).body;

    expect(signOut.status).toBe(204);
    expect(signOut.headers.get("set-cookie")).toMatch(/^yt_mcp_session=; Max-Age=0/);
    expect(after.status).toBe(401);
    expect(items.map((e) => [e.action, e.email])).toContainEqual(["sign_out", "owner@example.com"]);
  });

  it("refuses sign-out from another site", async () => {
    const { cookie } = await signIn(env, network, { provider: "google", email: "owner@example.com" });

    const foreign = await send("/auth/sign-out", { method: "POST", headers: { cookie, origin: "https://evil.example" } });
    const still = await send("/api/bootstrap", { headers: { cookie } });

    expect(foreign.status).toBe(403);
    expect(still.status).toBe(200);
  });

  it("ends a session once its email is removed in Settings, and adding it back doesn't revive it", async () => {
    const owner = await signInAs("owner@example.com");
    const friend = await signInAs("friend@example.com");

    const removed = await owner<Settings>("PATCH", "/api/settings", { allowedEmails: ["owner@example.com"] });
    const locked = await friend("GET", "/api/bootstrap");
    await owner("PATCH", "/api/settings", { allowedEmails: ["owner@example.com", "friend@example.com"] });
    const readded = await friend("GET", "/api/bootstrap");

    expect(removed.body.allowedEmails).toEqual(["owner@example.com"]);
    expect(locked.status).toBe(401);
    expect(readded.status).toBe(401);
  });
});

describe("Settings: who may sign in", () => {
  beforeEach(() => completeSetup(env, { hasGitHub: true }));

  it("shows the allowed emails and the GitHub app's client ID, never its secret", async () => {
    const owner = await signInAs("owner@example.com");

    const settings = await owner<Settings>("GET", "/api/settings");

    expect(settings.body).toMatchObject({ allowedEmails: ["owner@example.com"], githubClientId: GITHUB_CLIENT.clientId });
    expect(JSON.stringify(settings.body)).not.toContain(GITHUB_CLIENT.clientSecret);
  });

  it("changes the allowed emails and replaces or removes the GitHub app, recording settings_update", async () => {
    const owner = await signInAs("owner@example.com");

    const emails = await owner<Settings>("PATCH", "/api/settings", { allowedEmails: ["owner@example.com", "New@Example.com"] });
    const replaced = await owner<Settings>("PATCH", "/api/settings", { github: { clientId: "Iv1.other", clientSecret: "other-secret" } });
    const removed = await owner<Settings>("PATCH", "/api/settings", { github: null });
    const setup = await readSetup();
    const { items } = (await owner<Page<ActivityEntry>>("GET", "/api/activity")).body;

    expect(emails.body.allowedEmails).toEqual(["owner@example.com", "new@example.com"]);
    expect(replaced.body.githubClientId).toBe("Iv1.other");
    expect(removed.body.githubClientId).toBeNull();
    expect(setup.signInProviders).toEqual(["google"]);
    expect(items.filter((e) => e.action === "settings_update").map((e) => [e.email, e.detail])).toEqual([
      ["owner@example.com", { settings: ["githubApp"] }],
      ["owner@example.com", { settings: ["githubApp"] }],
      ["owner@example.com", { settings: ["allowedEmails"] }],
    ]);
  });

  it("won't remove the caller's own email, and checks the list", async () => {
    const owner = await signInAs("owner@example.com");

    const own = await owner<ApiError>("PATCH", "/api/settings", { allowedEmails: ["friend@example.com"] });
    const bad = await owner<ApiError>("PATCH", "/api/settings", { allowedEmails: ["not-an-email"] });

    expect(own.status).toBe(409);
    expect(own.body.error.message).toMatch(/your own email/);
    expect(bad.status).toBe(400);
    expect(bad.body.error.field).toBe("allowedEmails");
  });
});

describe("closing setup", () => {
  it("applies the allowlist while setup is open, and a refused sign-in leaves setup open", async () => {
    await completeSetup(env);

    await signIn(env, network, { provider: "google", email: "stranger@example.com" });

    expect((await readSetup()).setup.isOpen).toBe(true);
  });

  it("closes setup at the first sign-in, so the setup code then answers 409", async () => {
    await completeSetup(env);
    const code = readStoredCode();

    await signIn(env, network, { provider: "google", email: "owner@example.com" });
    const check = await send("/api/setup/check", { method: "POST", headers: { origin: ORIGIN, "content-type": "application/json" }, body: JSON.stringify({ code }) });

    expect((await readSetup()).setup.isOpen).toBe(false);
    expect(check.status).toBe(409);
  });

  it("reopens with YT_MCP_SETUP=1 after the first sign-in closed it, with a new code", async () => {
    await completeSetup(env);
    const first = readStoredCode();
    await signIn(env, network, { provider: "google", email: "owner@example.com" });

    env.YT_MCP_SETUP = "1";
    await prepareDataFolder(env, ORIGIN); // a restart
    const reopened = await readSetup();
    const code = readStoredCode();
    const check = await send("/api/setup/check", { method: "POST", headers: { origin: ORIGIN, "content-type": "application/json" }, body: JSON.stringify({ code }) });

    expect(reopened.setup.isOpen).toBe(true);
    expect(reopened.signInProviders).toEqual(["google"]);
    expect(code).toBeDefined();
    expect(code).not.toBe(first);
    expect(check.status).toBe(204);
  });
});
