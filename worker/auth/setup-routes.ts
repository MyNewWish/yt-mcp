// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** /api/setup: the setup state, and saving first-run setup with the code from the log. */
import { Hono, type Context } from "hono";
import { ACCESS_MODES, type AccessMode, type SetupState } from "../../shared/api";
import { readConnectorApp, writeConnectorApp } from "../channels/connector-app-store";
import { readConfigurationProblems } from "../config/configuration-checks";
import type { AppEnv } from "../http/app-env";
import { createErrorResponse } from "../http/errors";
import { readJsonObject } from "../http/field-values";
import {
  checkSetupCode,
  closeSetup,
  isSetupOpen,
  listSignInProviders,
  logSetupCode,
  readAccessMode,
  writeAccessMode,
  writeAllowedEmails,
  writeGitHubClient,
  type OAuthClient,
} from "./setup-store";

/** How many emails may sign in. */
const MAX_ALLOWED_EMAILS = 20;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** What sign-in setup saves, checked. */
export interface SignInSetup {
  google: OAuthClient | undefined;
  allowedEmails: string[] | undefined;
  /** null removes the GitHub app; undefined leaves it. */
  github: OAuthClient | null | undefined;
}

/** A field that failed the check. */
export class SetupFieldError extends Error {
  constructor(
    readonly field: string,
    message: string,
  ) {
    super(message);
  }
}

function readClient(value: unknown, field: string, name: string): OAuthClient {
  const client = (value ?? {}) as Record<string, unknown>;
  for (const key of ["clientId", "clientSecret"] as const) {
    const text = client[key];
    if (typeof text !== "string" || !text.trim() || text.length > 300) throw new SetupFieldError(`${field}.${key}`, `Paste the ${name} ${key === "clientId" ? "client ID" : "client secret"}.`);
  }
  return { clientId: (client.clientId as string).trim(), clientSecret: (client.clientSecret as string).trim() };
}

/** Checks a setup or settings body; a missing part is left as it is. Throws SetupFieldError. */
export function parseSignInSetup(body: Record<string, unknown>): SignInSetup {
  let allowedEmails: string[] | undefined;
  if (body.allowedEmails !== undefined) {
    const list = Array.isArray(body.allowedEmails) ? body.allowedEmails : [];
    allowedEmails = [...new Set(list.map((e) => (typeof e === "string" ? e.trim().toLowerCase() : "")))];
    if (allowedEmails.length === 0 || allowedEmails.length > MAX_ALLOWED_EMAILS) throw new SetupFieldError("allowedEmails", `List 1 to ${MAX_ALLOWED_EMAILS} emails allowed to sign in.`);
    const bad = allowedEmails.find((e) => !EMAIL_PATTERN.test(e));
    if (bad !== undefined) throw new SetupFieldError("allowedEmails", `"${bad}" isn't an email address.`);
  }
  return {
    google: body.google === undefined ? undefined : readClient(body.google, "google", "Google"),
    allowedEmails,
    github: body.github === undefined ? undefined : body.github === null ? null : readClient(body.github, "github", "GitHub"),
  };
}

/** The access mode sent, checked; undefined when it was left out. Throws SetupFieldError. */
export function parseAccessMode(value: unknown): AccessMode | undefined {
  if (value === undefined) return undefined;
  const mode = ACCESS_MODES.find((m) => m === value);
  if (!mode) throw new SetupFieldError("access", `Choose how people get in: ${ACCESS_MODES.map((m) => `"${m}"`).join(" or ")}.`);
  return mode;
}

/** Saves checked sign-in setup. The Google client becomes the YouTube Connector App, keeping its other values. */
export async function saveSignInSetup(c: Context<AppEnv>, setup: SignInSetup): Promise<void> {
  const env = c.env;
  if (setup.google) await writeConnectorApp(env, "youtube", { ...((await readConnectorApp(env, "youtube")) ?? {}), ...setup.google });
  const statements = [
    ...(setup.allowedEmails ? [writeAllowedEmails(env.DB, setup.allowedEmails)] : []),
    ...(setup.github !== undefined ? [await writeGitHubClient(env, setup.github)] : []),
  ];
  // The database refuses an empty batch; with no sign-in there may be nothing to save here.
  if (statements.length > 0) await env.DB.batch(statements);
}

/** Whether yt-mcp can run yet, setup's state, and the blocking problems if any. */
async function readSetupState(c: Context<AppEnv>): Promise<SetupState> {
  const env = c.env;
  const origin = new URL(c.req.url).origin;
  const blockingProblems = (await readConfigurationProblems(env)).filter((problem) => problem.severity === "blocking");
  const codes = blockingProblems.map((problem) => problem.code);
  const hasDb = Boolean(env.DB) && !codes.includes("key_mismatch");
  const isOpen = hasDb ? await isSetupOpen(env.DB) : false;
  if (isOpen) await logSetupCode(env, origin);
  return {
    isReady: blockingProblems.length === 0,
    configurationProblems: blockingProblems,
    // A blocking weak key means nothing is saved yet, so a new key loses nothing. On a mismatch the old key must come back instead.
    needsEncryptionKey: codes.includes("encryption_key_weak"),
    setup: {
      isOpen,
      redirectUrls: { youtube: `${origin}/oauth/youtube/callback`, google: `${origin}/auth/google/callback`, github: `${origin}/auth/github/callback` },
    },
    signInProviders: hasDb ? await listSignInProviders(env) : [],
    accessMode: hasDb ? await readAccessMode(env.DB) : null,
  };
}

/** A refusal for a setup request without the right code; null when it may go on. */
async function refuseWithoutCode(c: Context<AppEnv>, code: unknown): Promise<Response | null> {
  if (!(await isSetupOpen(c.env.DB))) return createErrorResponse("conflict", "Setup is done. Change sign-in in Settings, or start yt-mcp with YT_MCP_SETUP=1 to set up again.");
  const refusal = await checkSetupCode(c.env.DB, code);
  if (refusal === "rate_limited") return createErrorResponse("rate_limited", "Too many wrong codes. Try again in an hour.");
  if (refusal === "wrong") return createErrorResponse("forbidden", "That isn't the setup code. Find it with `docker compose logs yt-mcp` (or in the `npm run dev` output).", "code");
  return null;
}

/** The /api/setup routes: they answer with no sign-in and despite blocking problems. */
export const setupRoutes = new Hono<AppEnv>();

setupRoutes.get("/", async (c) => c.json(await readSetupState(c)));

setupRoutes.post("/check", async (c) => {
  const body = await readJsonObject(c.req.raw);
  return (await refuseWithoutCode(c, body?.code)) ?? c.body(null, 204);
});

setupRoutes.put("/", async (c) => {
  const body = (await readJsonObject(c.req.raw)) ?? {};
  const refusal = await refuseWithoutCode(c, body.code);
  if (refusal) return refusal;
  try {
    const access = parseAccessMode(body.access) ?? "sign_in";
    const setup = parseSignInSetup(body);
    // YouTube uploads need the Google client whatever the choice.
    if (!setup.google) throw new SetupFieldError("google.clientId", "Paste the Google client ID.");
    if (access === "sign_in" && !setup.allowedEmails) throw new SetupFieldError("allowedEmails", "List the emails allowed to sign in.");
    await saveSignInSetup(c, setup);
    await writeAccessMode(c.env.DB, access).run();
    // With no sign-in there is no first sign-in to close setup, so saving closes it.
    if (access === "open") await closeSetup(c.env.DB);
  } catch (error) {
    if (error instanceof SetupFieldError) return createErrorResponse("validation", error.message, error.field);
    throw error;
  }
  return c.body(null, 204);
});
