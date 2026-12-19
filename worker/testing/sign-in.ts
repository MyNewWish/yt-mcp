// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** Runs first-run setup and signs in through the real Google or GitHub flow, against the fake network. */
import { vi } from "vitest";
import type { AccessMode, SignInProviderId } from "../../shared/api";
import worker from "../index";
import { createCookieCaller, ORIGIN, type ApiCaller } from "./api-client";
import { createFakeContext, type FakeEnv } from "./fake-env";
import type { FakeNetwork } from "./fake-network";

/** The sign-in apps setup saves in these tests. */
export const GOOGLE_CLIENT = { clientId: "123.apps.googleusercontent.com", clientSecret: "google-secret" };
export const GITHUB_CLIENT = { clientId: "Iv1.github", clientSecret: "github-secret" };

/** Saves setup with the code from the log, as the owner does on the setup page. */
export async function completeSetup(env: FakeEnv, input: { allowedEmails?: string[]; hasGitHub?: boolean; access?: AccessMode } = {}): Promise<void> {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const send = (method: string, path: string, body?: unknown) =>
    worker.fetch(new Request(`${ORIGIN}${path}`, { method, headers: { origin: ORIGIN, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }), env, createFakeContext());
  await send("GET", "/api/setup");
  const code = /setup code: (\w+)/.exec(log.mock.calls.flat().join(" "))?.[1];
  log.mockRestore();
  const saved = await send(
    "PUT",
    "/api/setup",
    input.access === "open"
      ? { code, access: "open", google: GOOGLE_CLIENT }
      : { code, google: GOOGLE_CLIENT, allowedEmails: input.allowedEmails ?? ["owner@example.com"], ...(input.hasGitHub ? { github: GITHUB_CLIENT } : {}) },
  );
  if (saved.status !== 204) throw new Error(`setup refused: ${await saved.text()}`);
}

/** Who signs in, and how. */
export interface SignInInput {
  provider: SignInProviderId;
  email: string;
  /** Defaults to true. */
  isVerified?: boolean;
  returnTo?: string;
  /** Defaults to ORIGIN; an https one gets the __Host- cookie. */
  origin?: string;
}

/** Answers Google's or GitHub's sign-in calls on the fake network for this email. */
export function answerSignIn(network: FakeNetwork, input: SignInInput): void {
  const isVerified = input.isVerified ?? true;
  if (input.provider === "github") {
    network.on("POST https://github.com/login/oauth/access_token", () => Response.json({ access_token: "gh-token", token_type: "bearer" }));
    network.on("GET https://api.github.com/user/emails", () =>
      Response.json([
        { email: "old@example.org", primary: false, verified: false },
        { email: input.email, primary: true, verified: isVerified },
      ]),
    );
  } else {
    network.on("POST https://oauth2.googleapis.com/token", () => Response.json({ access_token: "g-token", token_type: "Bearer" }));
    network.on("GET https://openidconnect.googleapis.com/v1/userinfo", () => Response.json({ email: input.email, email_verified: isVerified }));
  }
}

/** Runs start and callback; returns the callback's answer, the cookie it set and the state used. */
export async function signIn(env: FakeEnv, network: FakeNetwork, input: SignInInput) {
  answerSignIn(network, input);
  const origin = input.origin ?? ORIGIN;
  const query = input.returnTo ? `?returnTo=${encodeURIComponent(input.returnTo)}` : "";
  const start = await worker.fetch(new Request(`${origin}/auth/${input.provider}/start${query}`), env, createFakeContext());
  const state = new URL(start.headers.get("location") ?? "", origin).searchParams.get("state") ?? "";
  const response = await worker.fetch(new Request(`${origin}/auth/${input.provider}/callback?code=the-code&state=${state}`), env, createFakeContext());
  const cookie = (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  return { start, response, cookie, state };
}

/** A dashboard caller carrying a cookie from signIn. */
export function createSignedInCaller(env: FakeEnv, cookie: string): ApiCaller {
  return createCookieCaller(env, async () => cookie);
}
