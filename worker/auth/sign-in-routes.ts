// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** The browser side of sign-in: /auth/:signInProvider/start and /callback, and POST /auth/sign-out. */
import { Hono } from "hono";
import type { SignInProviderId } from "../../shared/api";
import { buildActor, recordActivity } from "../activity/activity-log";
import { createPkceChallenge, createRandomToken } from "../crypto";
import type { Env } from "../env";
import type { AppEnv } from "../http/app-env";
import { recordInstanceUrl } from "../settings";
import { endSession, readSessionEmail, startSession } from "./sessions";
import { closeSetup, isSetupOpen, listSignInProviders, readAccessMode, readAllowedEmails } from "./setup-store";
import { isAppRejectionCode, SIGN_IN_APP_CONFIGS, SignInAppCodeError, SignInAppError } from "./sign-in-apps";

/** How long the browser has to come back from GitHub or Google. */
const SIGN_IN_STATE_LIFETIME_MS = 10 * 60_000;

/** Why sign-in was refused; the sign-in page explains each. */
type SignInError = "not_allowed" | "not_verified" | "expired" | "denied" | "failed" | "app_rejected";

/** What a sign-in state remembers between start and callback. */
interface SignInState {
  provider: SignInProviderId;
  codeVerifier: string;
  returnTo: string;
}

/** A path on this site to return to after sign-in; anything else becomes "/". */
function toLocalPath(value: string | undefined): string {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) return "/";
  return value;
}

/** The redirect URI registered with GitHub or Google, as the setup page shows it. */
function buildRedirectUri(origin: string, provider: SignInProviderId): string {
  return `${origin}/auth/${provider}/callback`;
}

/** The sign-in app's client, if the provider is one this instance offers; none with no sign-in. */
async function readOfferedClient(env: Env, provider: string) {
  if ((await readAccessMode(env.DB)) === "open") return null;
  const match = (await listSignInProviders(env)).find((p) => p === provider);
  if (!match) return null;
  const client = await SIGN_IN_APP_CONFIGS[match].readClient(env);
  return client ? { provider: match, client } : null;
}

/** The /auth routes. */
export const authRoutes = new Hono<AppEnv>();

authRoutes.get("/:signInProvider/start", async (c) => {
  const offered = await readOfferedClient(c.env, c.req.param("signInProvider"));
  if (!offered) return c.redirect("/", 302);
  const { provider, client } = offered;
  const config = SIGN_IN_APP_CONFIGS[provider];
  const state = createRandomToken();
  const codeVerifier = createRandomToken();
  const data: SignInState = { provider, codeVerifier, returnTo: toLocalPath(c.req.query("returnTo")) };
  await c.env.DB.prepare("INSERT INTO oauth_states (state, kind, data, expires_at) VALUES (?, 'sign_in', ?, ?)")
    .bind(state, JSON.stringify(data), Date.now() + SIGN_IN_STATE_LIFETIME_MS)
    .run();

  const url = new URL(config.authorizeUrl);
  url.search = new URLSearchParams({
    client_id: client.clientId,
    redirect_uri: buildRedirectUri(new URL(c.req.url).origin, provider),
    response_type: "code",
    scope: config.scope,
    state,
    code_challenge: await createPkceChallenge(codeVerifier),
    code_challenge_method: "S256",
  }).toString();
  return c.redirect(url.toString(), 302);
});

authRoutes.get("/:signInProvider/callback", async (c) => {
  const refuse = (error: SignInError) => c.redirect(`/sign-in?error=${error}`, 302);
  const name = c.req.param("signInProvider");
  // The sign-in page names the app's redirect URI, so it needs to know which one was turned down.
  const rejectApp = () => c.redirect(`/sign-in?error=${"app_rejected" satisfies SignInError}&provider=${name}`, 302);
  const origin = new URL(c.req.url).origin;
  const offered = await readOfferedClient(c.env, name);
  if (!offered) return c.redirect("/", 302);
  const { provider, client } = offered;

  // Single use: the row is deleted as it is read.
  const row = await c.env.DB.prepare("DELETE FROM oauth_states WHERE state = ? AND kind = 'sign_in' RETURNING data, expires_at")
    .bind(c.req.query("state") ?? "")
    .first<{ data: string; expires_at: number }>();
  const saved = row ? (JSON.parse(row.data) as SignInState) : null;
  if (!row || !saved || row.expires_at <= Date.now() || saved.provider !== provider) return refuse("expired");
  const errorCode = c.req.query("error");
  if (errorCode) {
    console.error("sign-in refused by", provider, errorCode);
    if (isAppRejectionCode(errorCode)) return rejectApp();
    // Only the person cancelling is "denied"; anything else on GitHub's or Google's side is worth another try.
    return refuse(errorCode === "access_denied" ? "denied" : "failed");
  }
  const code = c.req.query("code");
  if (!code) return refuse("denied");

  let emails;
  try {
    emails = await SIGN_IN_APP_CONFIGS[provider].fetchEmails({ code, codeVerifier: saved.codeVerifier, redirectUri: buildRedirectUri(origin, provider), ...client });
  } catch (error) {
    if (!(error instanceof SignInAppError)) throw error;
    console.error("sign-in failed", error.message);
    return error instanceof SignInAppCodeError && isAppRejectionCode(error.code) ? rejectApp() : refuse("failed");
  }

  const allowedEmails = await readAllowedEmails(c.env.DB);
  const allowed = emails.filter((e) => allowedEmails.includes(e.email.trim().toLowerCase()));
  const verified = allowed.find((e) => e.isVerified);
  if (!verified) {
    // Only allowed emails get an entry, so strangers can't fill the table.
    for (const email of new Set(allowed.map((e) => e.email.trim().toLowerCase()))) {
      const input = { action: "sign_in_refused", detail: { signInProvider: provider }, outcome: "failed", failure: "not_verified" } as const;
      await recordActivity(c.env.DB, buildActor(c.req.raw, null, email), input);
    }
    return refuse(allowed.length > 0 ? "not_verified" : "not_allowed");
  }

  const email = verified.email.trim().toLowerCase();
  await startSession(c, email);
  if (await isSetupOpen(c.env.DB)) await closeSetup(c.env.DB);
  await recordActivity(c.env.DB, buildActor(c.req.raw, null, email), { action: "sign_in", detail: { signInProvider: provider } });
  await recordInstanceUrl(c.env.DB, origin);
  return c.redirect(saved.returnTo, 302);
});

authRoutes.post("/sign-out", async (c) => {
  // Read first: only a live session's ending is an Activity entry.
  const email = await readSessionEmail(c);
  await endSession(c);
  if (email) await recordActivity(c.env.DB, buildActor(c.req.raw, null, email), { action: "sign_out" });
  return c.body(null, 204);
});
