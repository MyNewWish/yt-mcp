// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** Calls the Worker as the dashboard does: same origin, no sign-in. */
import type { Env } from "../env";
import worker from "../index";
import { createFakeContext } from "./fake-env";

/** Where tests reach the Worker: a local address, as yt-mcp only answers those. */
export const ORIGIN = "http://localhost:8787";

/** Sends one request; JSON bodies are encoded for you, bytes are sent as they are. */
export type ApiCaller = <T = unknown>(method: string, path: string, body?: unknown, extraHeaders?: Record<string, string>) => Promise<{ status: number; body: T; headers: Headers }>;

/** A caller carrying this origin, as the dashboard's requests do. */
export function createDashboardCaller(env: Env): ApiCaller {
  return async <T>(method: string, path: string, body?: unknown, extraHeaders: Record<string, string> = {}) => {
    const isRaw = body instanceof Uint8Array;
    const headers: Record<string, string> = { origin: ORIGIN, ...(body !== undefined && !isRaw ? { "content-type": "application/json" } : {}), ...extraHeaders };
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
