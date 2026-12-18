// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** Calls the Worker as the signed-in owner, as the dashboard does. */
import type { Env } from "../env";
import worker from "../index";
import { createFakeContext } from "./fake-env";
import type { FakeNetwork } from "./fake-network";
import { ORIGIN, signIn, withGitHubSignIn } from "./sign-in";

/** Sends one request; JSON bodies are encoded for you, bytes are sent as they are. */
export type ApiCaller = <T = unknown>(method: string, path: string, body?: unknown, extraHeaders?: Record<string, string>) => Promise<{ status: number; body: T; headers: Headers }>;

/** Signs the owner in (GitHub) and returns a caller carrying the session cookie and this origin. */
export async function createSignedInCaller(env: Env, network: FakeNetwork): Promise<ApiCaller> {
  withGitHubSignIn(env);
  const { cookie } = await signIn(env, network, { provider: "github", email: "owner@example.com" });
  return async <T>(method: string, path: string, body?: unknown, extraHeaders: Record<string, string> = {}) => {
    const isRaw = body instanceof Uint8Array;
    const headers: Record<string, string> = { cookie, origin: ORIGIN, ...(body !== undefined && !isRaw ? { "content-type": "application/json" } : {}), ...extraHeaders };
    const requestBody = body === undefined ? undefined : isRaw ? body : JSON.stringify(body);
    const request = new Request(`${ORIGIN}${path}`, { method, headers, body: requestBody as BodyInit | undefined });
    const response = await worker.fetch(request, env, createFakeContext());
    const text = await response.text();
    let parsed: unknown = text;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      // Not JSON (media bytes, plain text): keep the text.
    }
    return { status: response.status, body: parsed as T, headers: response.headers };
  };
}
