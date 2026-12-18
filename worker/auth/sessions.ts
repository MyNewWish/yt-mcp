// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** Server-side sessions: the cookie holds a random token; D1 holds its hash, the email and the expiry. */
import type { Context, MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { isKeyMismatch, KeyMismatchError } from "../config/key-check";
import { createRandomToken, hashSha256 } from "../crypto";
import { createErrorResponse } from "../http/errors";
import type { AppEnv } from "../http/app-env";
import { isEmailAllowed, readSetupState } from "./allowlist";

/** The cookie's name; Hono adds the __Host- prefix, which pins it to this origin over HTTPS. */
const SESSION_COOKIE = "fanout_session";
/** How long a sign-in lasts. */
export const SESSION_LIFETIME_MS = 30 * 86_400_000;

/** Starts a session for an allowed email and sets its cookie. */
export async function startSession(c: Context<AppEnv>, email: string): Promise<void> {
  const token = createRandomToken();
  const now = Date.now();
  await c.env.DB.prepare("INSERT INTO sessions (id, email, created_at, expires_at) VALUES (?, ?, ?, ?)")
    .bind(await hashSha256(token), email, now, now + SESSION_LIFETIME_MS)
    .run();
  setCookie(c, SESSION_COOKIE, token, {
    prefix: "host",
    path: "/",
    httpOnly: true,
    secure: true,
    sameSite: "Lax",
    maxAge: SESSION_LIFETIME_MS / 1000,
  });
}

/** The email of the session in this request's cookie, if it is live and still allowed; ends it otherwise. */
export async function readSessionEmail(c: Context<AppEnv>): Promise<string | null> {
  if (!(await readSetupState(c.env, new URL(c.req.url).origin)).isSignInConfigured) return null;
  const token = getCookie(c, SESSION_COOKIE, "host");
  if (!token) return null;
  const id = await hashSha256(token);
  const row = await c.env.DB.prepare("SELECT email, expires_at FROM sessions WHERE id = ?")
    .bind(id)
    .first<{ email: string; expires_at: number }>();
  if (!row) return null;
  if (row.expires_at <= Date.now() || !isEmailAllowed(c.env, row.email)) {
    await c.env.DB.prepare("DELETE FROM sessions WHERE id = ?").bind(id).run();
    return null;
  }
  return row.email;
}

/** Ends this request's session, if any, and clears its cookie. */
export async function endSession(c: Context<AppEnv>): Promise<void> {
  const token = getCookie(c, SESSION_COOKIE, "host");
  if (token) await c.env.DB.prepare("DELETE FROM sessions WHERE id = ?").bind(await hashSha256(token)).run();
  deleteCookie(c, SESSION_COOKIE, { prefix: "host", path: "/", secure: true, httpOnly: true, sameSite: "Lax" });
}

/**
 * Middleware for signed-in routes: 401 without a live, allowed session (key_mismatch when a changed
 * ENCRYPTION_KEY is why); sets `email` otherwise.
 */
export function requireSession(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const email = await readSessionEmail(c);
    if (!email) {
      const { configurationProblems } = await readSetupState(c.env, new URL(c.req.url).origin);
      if (configurationProblems.some(isKeyMismatch)) throw new KeyMismatchError();
      return createErrorResponse("unauthenticated", "Sign in first.");
    }
    c.set("email", email);
    await next();
  };
}

/** Removes expired sessions and sign-in states; run from the cron. */
export async function deleteExpiredSessions(db: D1Database, now: number): Promise<void> {
  await db.batch([
    db.prepare("DELETE FROM sessions WHERE expires_at <= ?").bind(now),
    db.prepare("DELETE FROM oauth_states WHERE expires_at <= ?").bind(now),
  ]);
}
