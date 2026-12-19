// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * /oauth/:connectorId/callback: where a network's sign-in returns the browser after the user approved
 * yt-mcp. Its single-use state proves a signed-in start; the session cookie, which travels on this
 * top-level navigation, names who for Activity. Answers with redirects.
 */
import { Hono } from "hono";
import { buildActor, recordChannelsConnected } from "../activity/activity-log";
import { saveConnectedChannels } from "../channels/channel-store";
import { readConnectorApp } from "../channels/connector-app-store";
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
    if (connected.length === 0) return fail(`${connector.name} found no channel to connect.`);
    const channels = await saveConnectedChannels(c.env, connector, connected);
    await recordChannelsConnected(c.env.DB, buildActor(c.req.raw, null, await readSessionEmail(c)), connector.id, channels);
    return c.redirect(`${setupPath}?connected=${encodeURIComponent(channels.map((a) => a.label).join(", "))}`);
  } catch (error) {
    if (error instanceof ConnectorError) return fail(error.message);
    throw error;
  }
});
