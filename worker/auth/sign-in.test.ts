// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// Sign-in, sessions, the allowlist and the public setup page, through the Worker (spec, seam 1).
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";
import type { SetupState, SignInProvider } from "../../shared/api";
import type { Env } from "../env";
import worker from "../index";
import { createFakeContext, createFakeEnv } from "../testing/fake-env";
import { createFakeNetwork, type FakeNetwork } from "../testing/fake-network";
import { ORIGIN, signIn, withGitHubSignIn, withGoogleSignIn } from "../testing/sign-in";

let network: FakeNetwork;

beforeEach(() => {
  network = createFakeNetwork();
  vi.stubGlobal("fetch", network.fetch);
});
afterEach(() => vi.unstubAllGlobals());

function request(path: string, init: RequestInit = {}): Request {
  return new Request(`${ORIGIN}${path}`, { redirect: "manual", ...init });
}

describe("the public setup page", () => {
  it("says sign-in isn't set up and gives the callback URLs when no sign-in app is configured", async () => {
    const response = await worker.fetch(request("/api/setup"), createFakeEnv(), createFakeContext());

    expect(await response.json()).toEqual({
      isSignInConfigured: false,
      signInProviders: [],
      configurationProblems: [expect.objectContaining({ variable: "AUTH_GITHUB_* or AUTH_GOOGLE_*", severity: "blocking" })],
      needsEncryptionKey: false,
      callbackUrls: { github: `${ORIGIN}/auth/github/callback`, google: `${ORIGIN}/auth/google/callback` },
    } satisfies SetupState);
  });

  it("reports sign-in configured once a GitHub app is set", async () => {
    const response = await worker.fetch(request("/api/setup"), withGitHubSignIn(createFakeEnv()), createFakeContext());

    expect(await response.json()).toMatchObject({ isSignInConfigured: true, signInProviders: ["github"] });
  });

  it("keeps sign-in off and names the missing secrets while the allowlist or encryption key is missing", async () => {
    const env = withGitHubSignIn(createFakeEnv());
    env.ALLOWED_EMAILS = "";

    const setup = await worker.fetch(request("/api/setup"), env, createFakeContext());
    const start = await worker.fetch(request("/auth/github/start"), env, createFakeContext());

    expect(await setup.json()).toMatchObject({ isSignInConfigured: false, configurationProblems: [{ variable: "ALLOWED_EMAILS", severity: "blocking" }] });
    expect(start.headers.get("location")).toBe("/");
    expect(network.requests).toEqual([]);
  });
});

describe("signing in", () => {
  it("sends the browser to GitHub with a state and an S256 PKCE challenge", async () => {
    const response = await worker.fetch(request("/auth/github/start"), withGitHubSignIn(createFakeEnv()), createFakeContext());
    const location = new URL(response.headers.get("location") ?? "");

    expect(response.status).toBe(302);
    expect(location.origin + location.pathname).toBe("https://github.com/login/oauth/authorize");
    expect(location.searchParams.get("client_id")).toBe("gh-client");
    expect(location.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/auth/github/callback`);
    expect(location.searchParams.get("scope")).toBe("read:user user:email");
    expect(location.searchParams.get("code_challenge_method")).toBe("S256");
    expect(location.searchParams.get("state")).toMatch(/^[\w-]{40,}$/);
  });

  it("admits a verified GitHub email on the allowlist, whatever its letter case", async () => {
    const env = withGitHubSignIn(createFakeEnv());
    env.ALLOWED_EMAILS = "Owner@Example.com, friend@example.com";

    const { response, cookie } = await signIn(env, network, { provider: "github", email: "owner@example.COM" });
    const session = await worker.fetch(request("/api/session", { headers: { cookie } }), env, createFakeContext());

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/");
    expect(response.headers.get("set-cookie")).toMatch(/HttpOnly; Secure; SameSite=Lax/);
    expect(await session.json()).toEqual({ isSignedIn: true, email: "owner@example.com" });
  });

  it("admits a verified Google email on the allowlist", async () => {
    const env = withGoogleSignIn(createFakeEnv());

    const { cookie } = await signIn(env, network, { provider: "google", email: "owner@example.com" });
    const session = await worker.fetch(request("/api/session", { headers: { cookie } }), env, createFakeContext());

    expect(await session.json()).toEqual({ isSignedIn: true, email: "owner@example.com" });
  });

  it("refuses an email that isn't on the allowlist", async () => {
    const env = withGitHubSignIn(createFakeEnv());

    const { response } = await signIn(env, network, { provider: "github", email: "stranger@example.com" });

    expect(response.headers.get("location")).toBe("/sign-in?error=not_allowed");
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("refuses an allowed email the sign-in provider hasn't verified", async () => {
    const env = withGoogleSignIn(createFakeEnv());

    const { response } = await signIn(env, network, { provider: "google", email: "owner@example.com", isVerified: false });

    expect(response.headers.get("location")).toBe("/sign-in?error=not_verified");
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("uses each sign-in state once", async () => {
    const env = withGitHubSignIn(createFakeEnv());
    const { state } = await signIn(env, network, { provider: "github", email: "owner@example.com" });

    const replay = await worker.fetch(request(`/auth/github/callback?code=again&state=${state}`), env, createFakeContext());

    expect(replay.headers.get("location")).toBe("/sign-in?error=expired");
    expect(replay.headers.get("set-cookie")).toBeNull();
  });

  it("returns to the page that asked for sign-in, but never to another site", async () => {
    const env = withGitHubSignIn(createFakeEnv());

    const local = await signIn(env, network, { provider: "github", email: "owner@example.com", returnTo: "/posts?status=failed" });
    const foreign = await signIn(env, network, { provider: "github", email: "owner@example.com", returnTo: "//evil.example/x" });

    expect(local.response.headers.get("location")).toBe("/posts?status=failed");
    expect(foreign.response.headers.get("location")).toBe("/");
  });
});

describe("when GitHub or Google turns sign-in down", () => {
  let errors: MockInstance<typeof console.error>;
  beforeEach(() => {
    errors = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => errors.mockRestore());

  /** Starts sign-in, then comes back to the callback with the query the provider added. */
  async function returnFromProvider(env: Env, provider: SignInProvider, query: string): Promise<Response> {
    const start = await worker.fetch(request(`/auth/${provider}/start`), env, createFakeContext());
    const state = new URL(start.headers.get("location") ?? "").searchParams.get("state") ?? "";
    return worker.fetch(request(`/auth/${provider}/callback?state=${state}&${query}`), env, createFakeContext());
  }

  /** Everything written to the error log, as one text. */
  function loggedText(): string {
    return errors.mock.calls.flat().map(String).join(" ");
  }

  it("says GitHub rejected the sign-in app when its secret is wrong, and logs GitHub's code but no secret", async () => {
    const env = withGitHubSignIn(createFakeEnv());
    network.on("POST https://github.com/login/oauth/access_token", () =>
      Response.json({ error: "incorrect_client_credentials", error_description: "The client_id and/or client_secret passed are incorrect." }),
    );

    const response = await returnFromProvider(env, "github", "code=the-code");

    expect(response.headers.get("location")).toBe("/sign-in?error=app_rejected&provider=github");
    expect(loggedText()).toContain("incorrect_client_credentials");
    expect(loggedText()).not.toContain("gh-secret");
  });

  it("says Google rejected the sign-in app when its client is wrong, and logs Google's code but no secret", async () => {
    const env = withGoogleSignIn(createFakeEnv());
    network.on("POST https://oauth2.googleapis.com/token", () =>
      Response.json({ error: "invalid_client", error_description: "Unauthorized" }, { status: 401 }),
    );

    const response = await returnFromProvider(env, "google", "code=the-code");

    expect(response.headers.get("location")).toBe("/sign-in?error=app_rejected&provider=google");
    expect(loggedText()).toContain("invalid_client");
    expect(loggedText()).not.toContain("google-secret");
  });

  it("says the sign-in app was rejected when the provider sends back redirect_uri_mismatch, and logs the code", async () => {
    const env = withGitHubSignIn(createFakeEnv());

    const response = await returnFromProvider(env, "github", "error=redirect_uri_mismatch&error_description=The+redirect_uri+is+not+associated");

    expect(response.headers.get("location")).toBe("/sign-in?error=app_rejected&provider=github");
    expect(loggedText()).toContain("redirect_uri_mismatch");
    expect(network.requests).toEqual([]);
  });

  it("still says sign-in was cancelled when the person cancels on Google's page", async () => {
    const env = withGoogleSignIn(createFakeEnv());

    const response = await returnFromProvider(env, "google", "error=access_denied");

    expect(response.headers.get("location")).toBe("/sign-in?error=denied");
  });

  it.each(["temporarily_unavailable", "server_error"])("says to try again when the provider sends back %s", async (code) => {
    const env = withGoogleSignIn(createFakeEnv());

    const response = await returnFromProvider(env, "google", `error=${code}`);

    expect(response.headers.get("location")).toBe("/sign-in?error=failed");
  });

  it("still says to try again when GitHub can't be reached", async () => {
    const env = withGitHubSignIn(createFakeEnv());
    network.on("POST https://github.com/login/oauth/access_token", () => {
      throw new TypeError("fetch failed");
    });

    const response = await returnFromProvider(env, "github", "code=the-code");

    expect(response.headers.get("location")).toBe("/sign-in?error=failed");
  });

  it("still says to try again when Google answers with a server error", async () => {
    const env = withGoogleSignIn(createFakeEnv());
    network.on("POST https://oauth2.googleapis.com/token", () => new Response("Service Unavailable", { status: 503 }));

    const response = await returnFromProvider(env, "google", "code=the-code");

    expect(response.headers.get("location")).toBe("/sign-in?error=failed");
  });
});

describe("sessions", () => {
  it("refuses signed-in routes without a session", async () => {
    const response = await worker.fetch(request("/api/bootstrap"), withGitHubSignIn(createFakeEnv()), createFakeContext());

    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ error: { code: "unauthenticated" } });
  });

  it("serves signed-in routes with a session and records the instance URL", async () => {
    const env = withGitHubSignIn(createFakeEnv());
    const { cookie } = await signIn(env, network, { provider: "github", email: "owner@example.com" });

    const response = await worker.fetch(request("/api/bootstrap", { headers: { cookie } }), env, createFakeContext());

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ user: { email: "owner@example.com" }, instanceUrl: ORIGIN });
  });

  it("ends the session on sign-out, so the same cookie stops working", async () => {
    const env = withGitHubSignIn(createFakeEnv());
    const { cookie } = await signIn(env, network, { provider: "github", email: "owner@example.com" });

    const signOut = await worker.fetch(
      request("/api/session/sign-out", { method: "POST", headers: { cookie, origin: ORIGIN } }),
      env,
      createFakeContext(),
    );
    const after = await worker.fetch(request("/api/bootstrap", { headers: { cookie } }), env, createFakeContext());

    expect(signOut.status).toBe(204);
    expect(signOut.headers.get("set-cookie")).toMatch(/Max-Age=0/);
    expect(after.status).toBe(401);
  });

  it("locks a person out on their next request once their email leaves the allowlist", async () => {
    const env = withGitHubSignIn(createFakeEnv());
    env.ALLOWED_EMAILS = "owner@example.com,friend@example.com";
    const { cookie } = await signIn(env, network, { provider: "github", email: "friend@example.com" });

    env.ALLOWED_EMAILS = "owner@example.com";
    const response = await worker.fetch(request("/api/bootstrap", { headers: { cookie } }), env, createFakeContext());
    env.ALLOWED_EMAILS = "owner@example.com,friend@example.com";
    const readded = await worker.fetch(request("/api/bootstrap", { headers: { cookie } }), env, createFakeContext());

    expect(response.status).toBe(401);
    expect(readded.status).toBe(401);
  });

  it("refuses a state-changing request from another origin, or with no origin at all", async () => {
    const env = withGitHubSignIn(createFakeEnv());
    const { cookie } = await signIn(env, network, { provider: "github", email: "owner@example.com" });

    const foreign = await worker.fetch(
      request("/api/session/sign-out", { method: "POST", headers: { cookie, origin: "https://evil.example" } }),
      env,
      createFakeContext(),
    );
    const missing = await worker.fetch(request("/api/session/sign-out", { method: "POST", headers: { cookie } }), env, createFakeContext());
    const still = await worker.fetch(request("/api/session", { headers: { cookie } }), env, createFakeContext());

    expect(foreign.status).toBe(403);
    expect(missing.status).toBe(403);
    expect(await still.json()).toMatchObject({ isSignedIn: true });
  });
});
