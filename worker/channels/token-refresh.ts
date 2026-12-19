// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * Keeping logins alive: renewing them inside their Connector's refresh-ahead window (from housekeeping, even
 * with no post due, and before an upload), warning 7 days before a login that can't renew expires, and
 * asking for a reconnect when one is dead. Logins belong to Connections; a Connection's renewals run
 * one at a time, since a network that rotates refresh tokens invalidates the old one on use.
 */
import type { ChannelId, ConnectionId, NotificationId, Tokens } from "../../shared/domain";
import type { Env } from "../env";
import { createId } from "../ids";
import { ConnectorError, type AnyConnector } from "../connector";
import { findConnector } from "../connectors/registry";
import { ensureEncryptionKey } from "../config/encryption-key";
import { EXPIRY_WARNING_MS } from "../scheduler";
import { readAppCredentials } from "./connector-app-store";
import { findReconnectAt, markConnectionNeedsReconnect, readChannelRecord, readConnectionLogin, saveConnectionTokens } from "./channel-store";
import type { Statement } from "../storage/sqlite-database";

const DAY_MS = 86_400_000;
/** Renewals started per housekeeping run, to stay well inside a Worker invocation's subrequest limit. */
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

/** Statements that mark a Connection as needing a reconnect and tell the user, once. */
function buildNeedsReconnect(env: Env, connectionId: ConnectionId, message: string, now: number): Statement[] {
  return [
    // Before the update: notify only on the change from active.
    env.DB.prepare(
      `INSERT INTO notifications (id, kind, message, suggestion, post_id, channel_id, connection_id, created_at)
       SELECT ?1, 'channel_needs_reconnect', ?2, 'Open Channels and reconnect it.', NULL, NULL, ?3, ?4
       WHERE EXISTS (SELECT 1 FROM connections WHERE id = ?3 AND status = 'active')`,
    ).bind(createId<NotificationId>("ntf"), message, connectionId, now),
    markConnectionNeedsReconnect(env.DB, connectionId),
  ];
}

/** "YouTube · Rye, Wheat": a Connection as the user knows it, by its Channels. */
async function describeConnection(env: Env, connectorName: string, connectionId: ConnectionId): Promise<string> {
  const { results } = await env.DB.prepare(
    "SELECT ch.label FROM connection_channels cc JOIN channels ch ON ch.id = cc.channel_id WHERE cc.connection_id = ? ORDER BY ch.created_at, ch.id",
  )
    .bind(connectionId)
    .all<{ label: string }>();
  return `${connectorName} · ${results.map((r) => r.label).join(", ") || "a sign-in"}`;
}

/** Renews one Connection's login. Call through requestRenewal, never directly. */
async function renewConnectionLogin(env: Env, connectionId: ConnectionId, isForced: boolean): Promise<RenewalOutcome> {
  const login = await readConnectionLogin(env, connectionId);
  const connector = login ? findConnector(login.connection.connectorId) : null;
  if (!login || !connector?.tokenRefresh || login.connection.status !== "active") return "not_due";
  const now = Date.now();
  if (!isForced && !isRenewalDue(connector, login.tokens, now)) return "not_due";
  // Connectors renew with a Channel in hand: any Channel this Connection reaches, with this login.
  const link = await env.DB.prepare("SELECT channel_id FROM connection_channels WHERE connection_id = ? LIMIT 1").bind(connectionId).first<{ channel_id: string }>();
  const channel = link ? await readChannelRecord(env, link.channel_id as ChannelId) : null;
  if (!channel) return "not_due";
  try {
    const tokens = await connector.tokenRefresh.refreshTokens({
      app: await readAppCredentials(env, connector),
      channel: { ...channel, connectionId, tokens: login.tokens },
      fetch: (input, init) => fetch(input, init),
    });
    await saveConnectionTokens(env, connectionId, tokens, findReconnectAt(connector, tokens));
    return "renewed";
  } catch (error) {
    if (error instanceof ConnectorError && error.needsReconnect) {
      const name = await describeConnection(env, connector.name, connectionId);
      await env.DB.batch(buildNeedsReconnect(env, connectionId, `${name} needs reconnecting: ${error.message}`, now));
      return "needs_reconnect";
    }
    // Temporary: the next housekeeping run or upload tries again.
    console.error(`Couldn't renew the login of connection ${connectionId}:`, error);
    return "failed";
  }
}

/** Renewals running now, by Connection; one process holds every Connection. */
const renewals = new Map<ConnectionId, Promise<RenewalOutcome>>();

/** Renews the login if it is due (or always, when forced). Callers arriving meanwhile share the one renewal. */
export async function requestRenewal(env: Env, connectionId: ConnectionId, isForced = false): Promise<RenewalOutcome> {
  let renewal = renewals.get(connectionId);
  if (!renewal) {
    renewal = ensureEncryptionKey(env)
      .then(() => renewConnectionLogin(env, connectionId, isForced))
      .finally(() => renewals.delete(connectionId));
    renewals.set(connectionId, renewal);
  }
  return renewal;
}

/** A connections row's fields housekeeping needs. */
interface LoginRow {
  id: string;
  connector_id: string;
  token_expires_at: number | null;
  reconnect_at: number | null;
}

/**
 * Housekeeping's part: renews logins inside their refresh window, warns 7 days before a login that can't
 * renew expires, and asks for a reconnect once it has.
 */
export async function keepLoginsAlive(env: Env, now: number): Promise<void> {
  const { results } = await env.DB.prepare("SELECT id, connector_id, token_expires_at, reconnect_at FROM connections WHERE status = 'active'").all<LoginRow>();
  let renewalCount = 0;
  for (const row of results) {
    const connector = findConnector(row.connector_id);
    if (!connector) continue;
    const connectionId = row.id as ConnectionId;
    if (row.reconnect_at !== null && row.reconnect_at <= now) {
      const name = await describeConnection(env, connector.name, connectionId);
      await env.DB.batch(buildNeedsReconnect(env, connectionId, `${name} has expired and needs reconnecting.`, now));
      continue;
    }
    const refresh = connector.tokenRefresh;
    // Others (X, YouTube) renew just before an upload: renewing hourly logins for nothing would waste calls.
    if (refresh?.isRenewedInBackground && row.token_expires_at !== null && row.token_expires_at - refresh.refreshAheadMs <= now && renewalCount < MAX_RENEWALS_PER_RUN) {
      renewalCount++;
      const outcome = await requestRenewal(env, connectionId);
      if (outcome !== "not_due") continue;
    }
    const warningMs = refresh?.expiryWarningMs ?? EXPIRY_WARNING_MS;
    if (row.reconnect_at !== null && row.reconnect_at - warningMs <= now) await warnOnce(env, connector, row, warningMs, now);
  }
}

/** Raises a login_expiring Notification, once per expiry. */
async function warnOnce(env: Env, connector: AnyConnector, row: LoginRow, warningMs: number, now: number): Promise<void> {
  const days = Math.max(1, Math.ceil((row.reconnect_at! - now) / DAY_MS));
  const name = await describeConnection(env, connector.name, row.id as ConnectionId);
  await env.DB.prepare(
    `INSERT INTO notifications (id, kind, message, suggestion, post_id, channel_id, connection_id, created_at)
     SELECT ?1, 'login_expiring', ?2, ?3, NULL, NULL, ?4, ?5
     WHERE NOT EXISTS (SELECT 1 FROM notifications WHERE kind = 'login_expiring' AND connection_id = ?4 AND created_at >= ?6)`,
  )
    .bind(
      createId<NotificationId>("ntf"),
      `${name} stops working in ${days} day${days === 1 ? "" : "s"}. ${connector.name} logins can't renew themselves.`,
      "Reconnect it before then.",
      row.id,
      now,
      row.reconnect_at! - warningMs - DAY_MS,
    )
    .run();
}
