// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * Keeping logins alive: renewing them inside their Connector's refresh-ahead window (from the cron, even
 * with no post due, and before a Step), warning 7 days before a login that can't renew expires, and
 * asking for a reconnect when one is dead. Renewals run through the Account's Durable Object, one at a time.
 */
import type { AccountId, NotificationId, Tokens } from "../../shared/domain";
import type { Env } from "../env";
import { createId } from "../ids";
import { ConnectorError, type AnyConnector } from "../connector";
import { findConnector } from "../connectors/registry";
import { EXPIRY_WARNING_MS } from "../scheduler";
import { readAppCredentials } from "./connector-app-store";
import { findReconnectAt, markAccountNeedsReconnect, readAccountRecord, saveAccountTokens } from "./account-store";

const DAY_MS = 86_400_000;
/** Renewals started per cron run, to stay well inside a Worker invocation's subrequest limit. */
const MAX_RENEWALS_PER_RUN = 10;

/** How a renewal went. */
export const RENEWAL_OUTCOMES = ["renewed", "not_due", "needs_reconnect", "failed"] as const;
/** How a renewal went. */
export type RenewalOutcome = (typeof RENEWAL_OUTCOMES)[number];

/** Whether this login can and should be renewed at `now`. */
export function isRenewalDue(connector: AnyConnector, tokens: Tokens, now: number): boolean {
  const refresh = connector.tokenRefresh;
  return Boolean(refresh?.canRefresh(tokens) && tokens.expiresAt !== null && tokens.expiresAt - refresh.refreshAheadMs <= now);
}

/** Statements that mark an Account as needing a reconnect and tell the user, once. */
function buildNeedsReconnect(env: Env, accountId: AccountId, message: string, now: number): D1PreparedStatement[] {
  return [
    // Before the update: notify only on the change from active.
    env.DB.prepare(
      `INSERT INTO notifications (id, kind, message, suggestion, post_id, delivery_id, account_id, created_at)
       SELECT n.id, n.kind, n.message, n.suggestion, NULL, NULL, n.account_id, n.created_at
       FROM (SELECT ?1 AS id, 'account_needs_reconnect' AS kind, ?2 AS message, 'Open Accounts and reconnect it.' AS suggestion, ?3 AS account_id, ?4 AS created_at) AS n
       WHERE EXISTS (SELECT 1 FROM accounts WHERE id = ?3 AND status = 'active')`,
    ).bind(createId<NotificationId>("ntf"), message, accountId, now),
    markAccountNeedsReconnect(env.DB, accountId),
  ];
}

/** Renews one Account's login. Call through the Account's Durable Object, never directly. */
export async function renewAccountLogin(env: Env, accountId: AccountId, isForced: boolean): Promise<RenewalOutcome> {
  const account = await readAccountRecord(env, accountId);
  const connector = account ? findConnector(account.connectorId) : null;
  if (!account || !connector?.tokenRefresh || account.status !== "active") return "not_due";
  const now = Date.now();
  if (!isForced && !isRenewalDue(connector, account.tokens, now)) return "not_due";
  try {
    const tokens = await connector.tokenRefresh.refreshTokens({ app: await readAppCredentials(env, connector), account, fetch: (input, init) => fetch(input, init) });
    await saveAccountTokens(env, accountId, tokens, findReconnectAt(connector, tokens));
    return "renewed";
  } catch (error) {
    if (error instanceof ConnectorError && error.needsReconnect) {
      await env.DB.batch(buildNeedsReconnect(env, accountId, `${connector.name} · ${account.label} needs reconnecting: ${error.message}`, now));
      return "needs_reconnect";
    }
    // Temporary: the next cron run or Step tries again.
    console.error(`Couldn't renew the login of account ${accountId}:`, error);
    return "failed";
  }
}

/** Asks the Account's Durable Object to renew its login. */
export async function requestRenewal(env: Env, accountId: AccountId, isForced = false): Promise<RenewalOutcome> {
  return env.ACCOUNT.get(env.ACCOUNT.idFromName(accountId)).renew(accountId, isForced);
}

/** An accounts row's fields the cron needs. */
interface LoginRow {
  id: string;
  provider_id: string;
  label: string;
  token_expires_at: number | null;
  reconnect_at: number | null;
}

/**
 * The cron's part: renews logins inside their refresh window, warns 7 days before a login that can't
 * renew expires, and asks for a reconnect once it has.
 */
export async function keepLoginsAlive(env: Env, now: number): Promise<void> {
  const { results } = await env.DB.prepare("SELECT id, provider_id, label, token_expires_at, reconnect_at FROM accounts WHERE status = 'active'").all<LoginRow>();
  let renewalCount = 0;
  for (const row of results) {
    const connector = findConnector(row.provider_id);
    if (!connector) continue;
    const accountId = row.id as AccountId;
    if (row.reconnect_at !== null && row.reconnect_at <= now) {
      await env.DB.batch(buildNeedsReconnect(env, accountId, `${connector.name} · ${row.label} has expired and needs reconnecting.`, now));
      continue;
    }
    const refresh = connector.tokenRefresh;
    // Others (X, YouTube) renew just before a Step: renewing hourly logins for nothing would waste calls.
    if (refresh?.isRenewedInBackground && row.token_expires_at !== null && row.token_expires_at - refresh.refreshAheadMs <= now && renewalCount < MAX_RENEWALS_PER_RUN) {
      renewalCount++;
      const outcome = await requestRenewal(env, accountId);
      if (outcome !== "not_due") continue;
    }
    const warningMs = refresh?.expiryWarningMs ?? EXPIRY_WARNING_MS;
    if (row.reconnect_at !== null && row.reconnect_at - warningMs <= now) await warnOnce(env, connector, row, warningMs, now);
  }
}

/** Raises a login_expiring Notification, once per expiry. */
async function warnOnce(env: Env, connector: AnyConnector, row: LoginRow, warningMs: number, now: number): Promise<void> {
  const days = Math.max(1, Math.ceil((row.reconnect_at! - now) / DAY_MS));
  await env.DB.prepare(
    `INSERT INTO notifications (id, kind, message, suggestion, post_id, delivery_id, account_id, created_at)
     SELECT ?1, 'login_expiring', ?2, ?3, NULL, NULL, ?4, ?5
     WHERE NOT EXISTS (SELECT 1 FROM notifications WHERE kind = 'login_expiring' AND account_id = ?4 AND created_at >= ?6)`,
  )
    .bind(
      createId<NotificationId>("ntf"),
      `${connector.name} · ${row.label} stops working in ${days} day${days === 1 ? "" : "s"}. ${connector.name} logins can't renew themselves.`,
      "Reconnect it before then.",
      row.id,
      now,
      row.reconnect_at! - warningMs - DAY_MS,
    )
    .run();
}
