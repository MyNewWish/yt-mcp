// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** Calls the Worker as the dashboard does: same origin, signed in as the owner. */
import { createSession, SESSION_COOKIE } from "../auth/sessions";
import { readAllowedEmails, writeAllowedEmails } from "../auth/setup-store";
import { hashSha256 } from "../crypto";
import { ensureMigrated } from "../db/migrate";
import type { Env } from "../env";
import worker from "../index";
import { createFakeContext } from "./fake-env";

/** Where tests reach the Worker: a local address, as yt-mcp only answers those. */
export const ORIGIN = "http://localhost:8787";
/** The email the dashboard caller is signed in as. */
export const OWNER_EMAIL = "owner@example.com";

/** Sends one request; JSON bodies are encoded for you, bytes are sent as they are. */
export type ApiCaller = <T = unknown>(method: string, path: string, body?: unknown, extraHeaders?: Record<string, string>) => Promise<{ status: number; body: T; headers: Headers }>;

/**
 * A session cookie for the owner, made without the Google or GitHub round trip, so setup stays open and no
 * sign-in app is saved: tests of those start from nothing. worker/auth/sign-in.test.ts covers the real flow.
 * It never expires, so tests that move the clock months ahead stay signed in.
 */
export async function createOwnerCookie(env: Env): Promise<string> {
  if (!env.DB) return "";
  await ensureMigrated(env.DB);
  const allowed = await readAllowedEmails(env.DB);
  if (!allowed.includes(OWNER_EMAIL)) await writeAllowedEmails(env.DB, [...allowed, OWNER_EMAIL]).run();
  const token = await createSession(env.DB, OWNER_EMAIL);
  await env.DB.prepare("UPDATE sessions SET expires_at = ? WHERE id = ?").bind(Number.MAX_SAFE_INTEGER, await hashSha256(token)).run();
  return `${SESSION_COOKIE}=${token}`;
}

/** Sends requests with this origin and the given cookie, as the dashboard's requests do. */
export function createCookieCaller(env: Env, readCookie: () => Promise<string>): ApiCaller {
  return async <T>(method: string, path: string, body?: unknown, extraHeaders: Record<string, string> = {}) => {
    const isRaw = body instanceof Uint8Array;
    const cookie = await readCookie();
    const headers: Record<string, string> = {
      origin: ORIGIN,
      ...(cookie ? { cookie } : {}),
      ...(body !== undefined && !isRaw ? { "content-type": "application/json" } : {}),
      ...extraHeaders,
    };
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

/** A caller signed in as OWNER_EMAIL; the session is made on its first request. */
export function createDashboardCaller(env: Env): ApiCaller {
  let cookie: Promise<string> | undefined;
  return createCookieCaller(env, () => (cookie ??= createOwnerCookie(env)));
}
