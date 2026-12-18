// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * /oauth/:connectorId/callback: where a network's sign-in returns the browser after the user approved
 * yt-mcp. Signed in (the session cookie travels on this top-level navigation); answers with redirects.
 */
import { Hono } from "hono";
import { buildActor, recordAccountsConnected } from "../activity/activity-log";
import { saveConnectedAccounts } from "../accounts/account-store";
import { readConnectorApp } from "../accounts/connector-app-store";
import { readSessionEmail } from "../auth/sessions";
import type { AppEnv } from "../http/app-env";
import { ConnectorError } from "../connector";
import { findConnector } from "../connectors/registry";
import { buildCallbackUrl } from "./connector-routes";

/** The pending sign-in saved when it started. */
interface ConnectState {
  connectorId: string;
  codeVerifier: string | null;
}

/** Mounted at /oauth. */
export const connectCallbackRoutes = new Hono<AppEnv>();

connectCallbackRoutes.get("/:connectorId/callback", async (c) => {
  const connector = findConnector(c.req.param("connectorId"));
  if (!connector || connector.connect.kind !== "oauth") return c.redirect("/connectors");
  const setupPath = `/connectors/${connector.id}`;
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
  if (!row || !state || row.expires_at < Date.now() || state.connectorId !== connector.id) return fail("That sign-in expired. Try connecting again.");
  const denied = url.searchParams.get("error_description") ?? url.searchParams.get("error");
  if (denied) return fail(`${connector.name} said: ${denied}`);
  const code = url.searchParams.get("code");
  if (!code) return fail(`${connector.name} didn't send a sign-in code. Try again.`);
  const app = await readConnectorApp(c.env, connector.id);
  if (!app) return fail(`Add your ${connector.name} app first.`);

  try {
    const connected = await connector.connect.exchangeCode({
      app,
      redirectUri: buildCallbackUrl(url.origin, connector),
      code,
      codeVerifier: state.codeVerifier,
      params: url.searchParams,
      fetch: (input, init) => fetch(input, init),
    });
    if (connected.length === 0) return fail(`${connector.name} found no account to connect.`);
    const accounts = await saveConnectedAccounts(c.env, connector, connected);
    await recordAccountsConnected(c.env.DB, buildActor(c.req.raw, email), connector.id, accounts);
    return c.redirect(`${setupPath}?connected=${encodeURIComponent(accounts.map((a) => a.label).join(", "))}`);
  } catch (error) {
    if (error instanceof ConnectorError) return fail(error.message);
    throw error;
  }
});
