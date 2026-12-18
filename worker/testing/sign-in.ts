// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** Signs a test user in through the real GitHub or Google flow, against the fake network. */
import type { Env } from "../env";
import worker from "../index";
import { createFakeContext } from "./fake-env";
import type { FakeNetwork } from "./fake-network";

/** The instance's address in tests. */
export const ORIGIN = "https://yt-mcp.example.workers.dev";

/** The env with a GitHub sign-in app configured. */
export function withGitHubSignIn<E extends Env>(env: E): E {
  return Object.assign(env, { AUTH_GITHUB_ID: "gh-client", AUTH_GITHUB_SECRET: "gh-secret" });
}

/** The env with a Google sign-in app configured. */
export function withGoogleSignIn<E extends Env>(env: E): E {
  return Object.assign(env, { AUTH_GOOGLE_ID: "google-client", AUTH_GOOGLE_SECRET: "google-secret" });
}

/** Who signs in, and how. */
export interface SignInInput {
  provider: "github" | "google";
  email: string;
  /** Defaults to true. */
  isVerified?: boolean;
  returnTo?: string;
  /** Headers the browser sends on the callback, e.g. cf-connecting-ip and user-agent. */
  headers?: Record<string, string>;
  /** The country Cloudflare puts on the callback request. */
  country?: string;
}

/** Runs start and callback; answers GitHub's or Google's calls on the fake network. */
export async function signIn(env: Env, network: FakeNetwork, input: SignInInput) {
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
    network.on("GET https://openidconnect.googleapis.com/v1/userinfo", () =>
      Response.json({ email: input.email, email_verified: isVerified }),
    );
  }
  const query = input.returnTo ? `?returnTo=${encodeURIComponent(input.returnTo)}` : "";
  const start = await worker.fetch(new Request(`${ORIGIN}/auth/${input.provider}/start${query}`), env, createFakeContext());
  const state = new URL(start.headers.get("location") ?? "").searchParams.get("state") ?? "";
  const callback = new Request(`${ORIGIN}/auth/${input.provider}/callback?code=the-code&state=${state}`, { headers: input.headers });
  if (input.country) Object.assign(callback, { cf: { country: input.country } });
  const response = await worker.fetch(callback, env, createFakeContext());
  const cookie = (response.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  return { response, cookie, state };
}
