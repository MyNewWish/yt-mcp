// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** /api/accounts: list, rename, disconnect, and composer hints. */
import { Hono } from "hono";
import { recordActivity } from "../activity/activity-log";
import type { AccountId } from "../../shared/domain";
import type { ComposerHints } from "../../shared/connector-data";
import { readAppCredentials } from "../accounts/connector-app-store";
import { deleteAccount, findAccount, listAccounts, readAccountRecord, renameAccount, toAccountSummary } from "../accounts/account-store";
import type { AppEnv } from "../http/app-env";
import { createErrorResponse, createConnectorErrorResponse } from "../http/errors";
import { readJsonObject } from "../http/field-values";
import { ConnectorError } from "../connector";
import { findConnector } from "../connectors/registry";
import { stopAccountDeliveries } from "../scheduler/run-delivery";

/** Longest label, so the dashboard's chips stay readable. */
const MAX_LABEL_LENGTH = 60;

/** The /api/accounts routes; signed in. */
export const accountRoutes = new Hono<AppEnv>();

accountRoutes.get("/", async (c) => {
  const now = Date.now();
  return c.json(await Promise.all((await listAccounts(c.env.DB)).map((a) => toAccountSummary(c.env.DB, a, now))));
});

accountRoutes.patch("/:accountId", async (c) => {
  const id = c.req.param("accountId") as AccountId;
  const body = await readJsonObject(c.req.raw);
  if (body?.label !== undefined) {
    const label = typeof body.label === "string" ? body.label.trim() : "";
    if (!label || label.length > MAX_LABEL_LENGTH) return createErrorResponse("validation", `A label needs 1 to ${MAX_LABEL_LENGTH} characters.`, "label");
    const renamed = await renameAccount(c.env.DB, id, label);
    if (!renamed) return createErrorResponse("not_found", "No such account.");
    await recordActivity(c.env.DB, c.get("actor"), { action: "account_update", target: { kind: "account", id, label }, detail: { connectorId: renamed.connectorId } });
    return c.json(await toAccountSummary(c.env.DB, renamed, Date.now()));
  }
  const account = await findAccount(c.env.DB, id);
  if (!account) return createErrorResponse("not_found", "No such account.");
  return c.json(await toAccountSummary(c.env.DB, account, Date.now()));
});

accountRoutes.delete("/:accountId", async (c) => {
  const accountId = c.req.param("accountId") as AccountId;
  const account = await findAccount(c.env.DB, accountId);
  if (!account) return createErrorResponse("not_found", "No such account.");
  await stopAccountDeliveries(c.env, accountId, "The account was disconnected.");
  await deleteAccount(c.env.DB, accountId);
  await recordActivity(c.env.DB, c.get("actor"), { action: "account_remove", target: { kind: "account", id: accountId, label: account.label }, detail: { connectorId: account.connectorId } });
  return c.body(null, 204);
});

accountRoutes.get("/:accountId/composer-hints", async (c) => {
  const account = await readAccountRecord(c.env, c.req.param("accountId") as AccountId);
  const connector = account ? findConnector(account.connectorId) : null;
  if (!account || !connector) return createErrorResponse("not_found", "No such account.");
  if (account.status === "needs_reconnect") return createErrorResponse("needs_reconnect", `Reconnect ${account.label} first.`);
  const defaults: ComposerHints = { notices: [], choicesByOption: {}, disabledOptions: [], maxVideoDurationMs: connector.content.videos.maxDurationMs ?? null };
  if (!connector.loadComposerHints) return c.json(defaults);
  try {
    return c.json(await connector.loadComposerHints({ app: await readAppCredentials(c.env, connector), account, fetch }));
  } catch (error) {
    if (!(error instanceof ConnectorError)) throw error;
    return createConnectorErrorResponse(error);
  }
});
