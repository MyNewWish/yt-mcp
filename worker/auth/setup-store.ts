// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * First-run setup and what it saves. Setup is open until the first sign-in; while it is, a one-time
 * code kept in the settings table is printed to the log, and only a request carrying it may save. Who
 * can reach the port but not Docker's logs (an AI in a devcontainer) can't take setup over.
 */
import type { AccessMode, SignInProviderId } from "../../shared/api";
import { decryptSaved } from "../config/key-check";
import { encryptJson, hashSha256 } from "../crypto";
import type { Env } from "../env";
import type { SqliteDatabase, Statement } from "../storage/sqlite-database";

/** The code's letters: no 0/O or 1/I, so it reads off a log without mistakes. */
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 8;
/** Wrong codes allowed per window, before even the right one is refused. */
const MAX_WRONG_CODES = 10;
const WRONG_CODE_WINDOW_MS = 3_600_000;

/** A sign-in app's OAuth client. */
export interface OAuthClient {
  clientId: string;
  clientSecret: string;
}

async function readValue(db: SqliteDatabase, key: string): Promise<string | null> {
  return (await db.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first<{ value: string }>())?.value ?? null;
}

function writeValue(db: SqliteDatabase, key: string, value: string): Statement {
  return db
    .prepare("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
    .bind(key, value, Date.now());
}

function deleteValue(db: SqliteDatabase, key: string): Statement {
  return db.prepare("DELETE FROM settings WHERE key = ?").bind(key);
}

/** Whether setup is open: until the first sign-in, or after YT_MCP_SETUP=1 reopened it. */
export async function isSetupOpen(db: SqliteDatabase): Promise<boolean> {
  return (await readValue(db, "setup_closed_at")) === null;
}

/** Closes setup and forgets its code; called at the first sign-in. */
export async function closeSetup(db: SqliteDatabase): Promise<void> {
  await db.batch([writeValue(db, "setup_closed_at", String(Date.now())), deleteValue(db, "setup_code"), deleteValue(db, "setup_failures")]);
}

/** Starting with YT_MCP_SETUP=1 reopens setup with a new code; nothing saved is lost. Called once per start. */
export async function reopenSetupIfAsked(env: Env): Promise<void> {
  if (env.YT_MCP_SETUP !== "1" || !env.DB) return;
  await env.DB.batch([deleteValue(env.DB, "setup_closed_at"), deleteValue(env.DB, "setup_code"), deleteValue(env.DB, "setup_failures")]);
}

/** Prints the setup code to the log, making it first if there is none. Only while setup is open. */
export async function logSetupCode(env: Env, origin: string): Promise<void> {
  let code = await readValue(env.DB, "setup_code");
  if (!code) {
    const bytes = crypto.getRandomValues(new Uint8Array(CODE_LENGTH));
    const made = Array.from(bytes, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");
    await env.DB.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('setup_code', ?, ?) ON CONFLICT (key) DO NOTHING").bind(made, Date.now()).run();
    code = (await readValue(env.DB, "setup_code"))!;
  }
  console.log(`yt-mcp setup code: ${code} (enter it on the setup page at ${origin})`);
}

/** Why a sent setup code is refused: wrong, or too many wrong ones lately; null when it's right. */
export async function checkSetupCode(db: SqliteDatabase, sent: unknown, now = Date.now()): Promise<"wrong" | "rate_limited" | null> {
  const failures = JSON.parse((await readValue(db, "setup_failures")) ?? '{"count":0,"since":0}') as { count: number; since: number };
  const isWindowOver = now - failures.since >= WRONG_CODE_WINDOW_MS;
  if (!isWindowOver && failures.count >= MAX_WRONG_CODES) return "rate_limited";
  const code = await readValue(db, "setup_code");
  const typed = typeof sent === "string" ? sent.trim().toUpperCase() : "";
  // Hashed first, so the comparison takes the same time whatever was typed.
  if (code && (await hashSha256(typed)) === (await hashSha256(code))) return null;
  const next = isWindowOver ? { count: 1, since: now } : { count: failures.count + 1, since: failures.since };
  await writeValue(db, "setup_failures", JSON.stringify(next)).run();
  return "wrong";
}

/** The emails allowed to sign in, lowercased. */
export async function readAllowedEmails(db: SqliteDatabase): Promise<string[]> {
  return JSON.parse((await readValue(db, "allowed_emails")) ?? "[]") as string[];
}

export function writeAllowedEmails(db: SqliteDatabase, emails: readonly string[]): Statement {
  return writeValue(db, "allowed_emails", JSON.stringify(emails));
}

/** How people get in. Data saved before the choice existed has no row: sign-in when emails are allowed, else nothing chosen yet. */
export async function readAccessMode(db: SqliteDatabase): Promise<AccessMode | null> {
  const saved = await readValue(db, "access_mode");
  if (saved === "sign_in" || saved === "open") return saved;
  return (await readAllowedEmails(db)).length > 0 ? "sign_in" : null;
}

/** Saves how people get in. */
export function writeAccessMode(db: SqliteDatabase, mode: AccessMode): Statement {
  return writeValue(db, "access_mode", mode);
}

/** The GitHub sign-in app, if one was saved. */
export async function readGitHubClient(env: Env): Promise<OAuthClient | null> {
  const saved = await readValue(env.DB, "github_client");
  return saved ? decryptSaved<OAuthClient>(env, saved) : null;
}

/** Saves the GitHub sign-in app, encrypted, or removes it. */
export async function writeGitHubClient(env: Env, client: OAuthClient | null): Promise<Statement> {
  return client ? writeValue(env.DB, "github_client", await encryptJson(env.ENCRYPTION_KEY, client)) : deleteValue(env.DB, "github_client");
}

/** The sign-in choices offered: Google once the YouTube client is saved, GitHub once its app is. */
export async function listSignInProviders(env: Env): Promise<SignInProviderId[]> {
  const [google, github] = await Promise.all([
    env.DB.prepare("SELECT 1 FROM connector_apps WHERE connector_id = 'youtube'").first(),
    readValue(env.DB, "github_client"),
  ]);
  return [...(google ? (["google"] as const) : []), ...(github ? (["github"] as const) : [])];
}
