// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * /oauth/:providerId/callback: where a network's sign-in returns the browser after the user approved
 * Fanout. Signed in (the session cookie travels on this top-level navigation); answers with redirects.
 */
import { Hono } from "hono";
import { buildActor, recordAccountsConnected } from "../activity/activity-log";
import { saveConnectedAccounts } from "../accounts/account-store";
import { readProviderApp } from "../accounts/provider-app-store";
import { readSessionEmail } from "../auth/sessions";
import type { AppEnv } from "../http/app-env";
import { ProviderError } from "../provider";
import { findProvider } from "../providers/registry";
import { buildCallbackUrl } from "./provider-routes";

/** The pending sign-in saved when it started. */
interface ConnectState {
  providerId: string;
  codeVerifier: string | null;
}

/** Mounted at /oauth. */
export const connectCallbackRoutes = new Hono<AppEnv>();

connectCallbackRoutes.get("/:providerId/callback", async (c) => {
  const provider = findProvider(c.req.param("providerId"));
  if (!provider || provider.connect.kind !== "oauth") return c.redirect("/providers");
  const setupPath = `/providers/${provider.id}`;
  const fail = (message: string) => c.redirect(`${setupPath}?error=${encodeURIComponent(message)}`);
  const email = await readSessionEmail(c);
  if (!email) return c.redirect("/");

  const url = new URL(c.req.url);
  const stateToken = url.searchParams.get("state") ?? "";
  // Single use: a replayed callback finds nothing.
  const row = await c.env.DB.prepare("DELETE FROM oauth_states WHERE state = ? AND kind = 'connect' RETURNING data, expires_at")
    .bind(stateToken)
    .first<{ data: string; expires_at: number }>();
  const state = row ? (JSON.parse(row.data) as ConnectState) : null;
  if (!row || !state || row.expires_at < Date.now() || state.providerId !== provider.id) return fail("That sign-in expired. Try connecting again.");
  const denied = url.searchParams.get("error_description") ?? url.searchParams.get("error");
  if (denied) return fail(`${provider.name} said: ${denied}`);
  const code = url.searchParams.get("code");
  if (!code) return fail(`${provider.name} didn't send a sign-in code. Try again.`);
  const app = await readProviderApp(c.env, provider.id);
  if (!app) return fail(`Add your ${provider.name} app first.`);

  try {
    const connected = await provider.connect.exchangeCode({
      app,
      redirectUri: buildCallbackUrl(url.origin, provider),
      code,
      codeVerifier: state.codeVerifier,
      params: url.searchParams,
      fetch: (input, init) => fetch(input, init),
    });
    if (connected.length === 0) return fail(`${provider.name} found no account to connect.`);
    const accounts = await saveConnectedAccounts(c.env, provider, connected);
    await recordAccountsConnected(c.env.DB, buildActor(c.req.raw, email), provider.id, accounts);
    return c.redirect(`${setupPath}?connected=${encodeURIComponent(accounts.map((a) => a.label).join(", "))}`);
  } catch (error) {
    if (error instanceof ProviderError) return fail(error.message);
    throw error;
  }
});
