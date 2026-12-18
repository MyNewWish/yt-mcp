// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** /api/connectors: the Connectors grid, the setup wizard and connecting Accounts. */
import { Hono } from "hono";
import { recordAccountsConnected, recordActivity } from "../activity/activity-log";
import type { ConnectorDetail, ConnectorSummary } from "../../shared/api";
import type { FieldValues } from "../../shared/connector-data";
import { countAccountsByConnector, saveConnectedAccounts, toAccountSummary } from "../accounts/account-store";
import { deleteConnectorApp, listSavedAppConnectorIds, mergeAppValues, readConnectorApp, toAppView, writeConnectorApp } from "../accounts/connector-app-store";
import { createPkceChallenge, createRandomToken } from "../crypto";
import type { Env } from "../env";
import type { AppEnv } from "../http/app-env";
import { createErrorResponse, createConnectorErrorResponse } from "../http/errors";
import { readJsonObject, validateFieldValues } from "../http/field-values";
import { ConnectorError, toOptionsJsonSchema, type AnyConnector } from "../connector";
import { findConnector, CONNECTORS } from "../connectors/registry";

/** How long a connect sign-in may take before its state expires. */
const CONNECT_STATE_LIFETIME_MS = 15 * 60_000;

/** A Connector in the grid. */
function toConnectorSummary(connector: AnyConnector, accountCount: number, isAppSaved: boolean): ConnectorSummary {
  return {
    id: connector.id,
    name: connector.name,
    icon: connector.icon,
    summary: connector.guide.summary,
    isAppConfigured: connector.appFields.length === 0 || isAppSaved,
    accountCount,
    content: connector.content,
    optionsSchema: toOptionsJsonSchema(connector),
    hasComposerHints: connector.loadComposerHints !== undefined,
    setupUrl: `/connectors/${connector.id}`,
  };
}

/** Every Connector with its Account count. */
export async function listConnectorSummaries(env: Env): Promise<ConnectorSummary[]> {
  const [counts, savedApps] = await Promise.all([countAccountsByConnector(env.DB), listSavedAppConnectorIds(env.DB)]);
  return CONNECTORS.map((connector) => toConnectorSummary(connector, counts.get(connector.id) ?? 0, savedApps.has(connector.id)));
}

/** Where a Connector's sign-in sends the browser back to; the user registers it in their Connector App. */
export function buildCallbackUrl(origin: string, connector: AnyConnector): string {
  return `${origin}/oauth/${connector.id}/callback`;
}

/** Everything the setup wizard shows. */
async function readConnectorDetail(env: Env, connector: AnyConnector, origin: string): Promise<ConnectorDetail> {
  const accountCount = (await countAccountsByConnector(env.DB)).get(connector.id) ?? 0;
  const saved = connector.appFields.length > 0 ? await readConnectorApp(env, connector.id) : null;
  return {
    ...toConnectorSummary(connector, accountCount, saved !== null),
    guide: connector.guide,
    appFields: connector.appFields,
    ...toAppView(connector.appFields, saved),
    connectKind: connector.connect.kind,
    credentialFields: connector.connect.kind === "credentials" ? connector.connect.fields : [],
    callbackUrl: connector.connect.kind === "oauth" ? buildCallbackUrl(origin, connector) : null,
    rateLimits: connector.rateLimits,
  };
}

/** The /api/connectors routes; signed in. */
export const connectorRoutes = new Hono<AppEnv>();

connectorRoutes.get("/", async (c) => c.json(await listConnectorSummaries(c.env)));

connectorRoutes.get("/:connectorId", async (c) => {
  const connector = findConnector(c.req.param("connectorId"));
  if (!connector) return createErrorResponse("not_found", "No such Connector.");
  return c.json(await readConnectorDetail(c.env, connector, new URL(c.req.url).origin));
});

connectorRoutes.put("/:connectorId/app", async (c) => {
  const connector = findConnector(c.req.param("connectorId"));
  if (!connector) return createErrorResponse("not_found", "No such Connector.");
  if (connector.appFields.length === 0) return createErrorResponse("validation", `${connector.name} needs no developer app.`);
  const body = await readJsonObject(c.req.raw);
  const typed = (body?.values ?? {}) as FieldValues;
  const values = mergeAppValues(connector.appFields, typed, await readConnectorApp(c.env, connector.id));
  const problem = validateFieldValues(connector.appFields, values, "values");
  if (problem) return createErrorResponse("validation", problem.message, problem.field);
  await writeConnectorApp(c.env, connector.id, values);
  // Never the values: the log mustn't leak a secret.
  await recordActivity(c.env.DB, c.get("actor"), { action: "connector_app_save", target: { kind: "connector_app", id: connector.id, label: connector.name } });
  return c.json(await readConnectorDetail(c.env, connector, new URL(c.req.url).origin));
});

connectorRoutes.delete("/:connectorId/app", async (c) => {
  const connector = findConnector(c.req.param("connectorId"));
  if (!connector) return createErrorResponse("not_found", "No such Connector.");
  await deleteConnectorApp(c.env, connector.id);
  await recordActivity(c.env.DB, c.get("actor"), { action: "connector_app_remove", target: { kind: "connector_app", id: connector.id, label: connector.name } });
  return c.body(null, 204);
});

connectorRoutes.post("/:connectorId/connect", async (c) => {
  const connector = findConnector(c.req.param("connectorId"));
  if (!connector) return createErrorResponse("not_found", "No such Connector.");
  const body = await readJsonObject(c.req.raw);
  if (connector.connect.kind === "oauth") {
    const app = await readConnectorApp(c.env, connector.id);
    if (!app) return createErrorResponse("connector_app_missing", `Add your ${connector.name} app first.`);
    const state = createRandomToken();
    const codeVerifier = connector.connect.pkce === "none" ? null : createRandomToken(48);
    const codeChallenge = codeVerifier ? await createPkceChallenge(codeVerifier, connector.connect.pkce === "s256_hex" ? "hex" : "base64url") : null;
    await c.env.DB.prepare("INSERT INTO oauth_states (state, kind, data, expires_at) VALUES (?, 'connect', ?, ?)")
      .bind(state, JSON.stringify({ connectorId: connector.id, codeVerifier }), Date.now() + CONNECT_STATE_LIFETIME_MS)
      .run();
    const redirectUri = buildCallbackUrl(new URL(c.req.url).origin, connector);
    return c.json({ redirectUrl: connector.connect.buildAuthorizeUrl({ app, redirectUri, state, codeChallenge }) });
  }
  const values = (body?.values ?? {}) as FieldValues;
  const problem = validateFieldValues(connector.connect.fields, values, "values");
  if (problem) return createErrorResponse("validation", problem.message, problem.field);

  let connected;
  try {
    connected = await connector.connect.verifyCredentials({ values, fetch });
  } catch (error) {
    if (!(error instanceof ConnectorError)) throw error;
    return createConnectorErrorResponse(error);
  }
  const accounts = await saveConnectedAccounts(c.env, connector, connected);
  await recordAccountsConnected(c.env.DB, c.get("actor"), connector.id, accounts);
  const now = Date.now();
  return c.json({ accounts: await Promise.all(accounts.map((a) => toAccountSummary(c.env.DB, a, now))) });
});
