// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** Server-side sessions: the cookie holds a random token; the database holds its hash, the email and the expiry. */
import type { Millis } from "../../shared/domain";
import type { Context, MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { createRandomToken, hashSha256 } from "../crypto";
import { createErrorResponse } from "../http/errors";
import type { AppEnv } from "../http/app-env";
import { readAccessMode, readAllowedEmails } from "./setup-store";
import type { SqliteDatabase } from "../storage/sqlite-database";

/** The cookie's name; over HTTPS Hono adds the __Host- prefix, which pins it to this origin. */
export const SESSION_COOKIE = "yt_mcp_session";
/** How long a sign-in lasts. */
export const SESSION_LIFETIME_MS = 30 * 86_400_000;

/** The cookie's attributes: Secure and __Host- only over HTTPS, since http://localhost can't keep a Secure cookie everywhere. */
function readCookieOptions(c: Context<AppEnv>) {
  const isHttps = new URL(c.req.url).protocol === "https:";
  return { path: "/", httpOnly: true, sameSite: "Lax" as const, secure: isHttps, prefix: isHttps ? ("host" as const) : undefined };
}

function readToken(c: Context<AppEnv>): string | undefined {
  return getCookie(c, SESSION_COOKIE, readCookieOptions(c).prefix);
}

/** Stores a new session for an email and returns the cookie's token. */
export async function createSession(db: SqliteDatabase, email: string): Promise<string> {
  const token = createRandomToken();
  const now = Date.now();
  await db.prepare("INSERT INTO sessions (id, email, created_at, expires_at) VALUES (?, ?, ?, ?)")
    .bind(await hashSha256(token), email, now, now + SESSION_LIFETIME_MS)
    .run();
  return token;
}

/** Starts a session for an allowed email and sets its cookie. */
export async function startSession(c: Context<AppEnv>, email: string): Promise<void> {
  setCookie(c, SESSION_COOKIE, await createSession(c.env.DB, email), { ...readCookieOptions(c), maxAge: SESSION_LIFETIME_MS / 1000 });
}

/** The email of the session in this request's cookie, if it is live and still allowed; ends it otherwise. */
export async function readSessionEmail(c: Context<AppEnv>): Promise<string | null> {
  const token = readToken(c);
  if (!token || !c.env.DB) return null;
  const id = await hashSha256(token);
  const row = await c.env.DB.prepare("SELECT email, expires_at FROM sessions WHERE id = ?").bind(id).first<{ email: string; expires_at: number }>();
  if (!row) return null;
  if (row.expires_at <= Date.now() || !(await readAllowedEmails(c.env.DB)).includes(row.email)) {
    await c.env.DB.prepare("DELETE FROM sessions WHERE id = ?").bind(id).run();
    return null;
  }
  return row.email;
}

/** Ends this request's session, if any, and clears its cookie. */
export async function endSession(c: Context<AppEnv>): Promise<void> {
  const token = readToken(c);
  if (token) await c.env.DB.prepare("DELETE FROM sessions WHERE id = ?").bind(await hashSha256(token)).run();
  deleteCookie(c, SESSION_COOKIE, readCookieOptions(c));
}

/**
 * Middleware for signed-in routes: 401 without a live session of a still-allowed email; sets `email`
 * otherwise. With no sign-in chosen everyone is let in, with a null email.
 */
export function requireSession(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (c.env.DB && (await readAccessMode(c.env.DB)) === "open") {
      c.set("email", null);
      return next();
    }
    const email = await readSessionEmail(c);
    if (!email) return createErrorResponse("unauthenticated", "Sign in first.");
    c.set("email", email);
    await next();
  };
}

/** Removes expired sessions; run from upkeep. */
export async function deleteExpiredSessions(db: SqliteDatabase, now: Millis): Promise<void> {
  await db.prepare("DELETE FROM sessions WHERE expires_at <= ?").bind(now).run();
}
