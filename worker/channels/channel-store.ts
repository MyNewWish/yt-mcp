// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** Channels in the database. Logins are stored encrypted; nothing here leaves the server except ChannelSummary. */
import type { ChannelSummary } from "../../shared/api";
import { DEFAULT_FIELD_SETTINGS, type FieldSettings } from "../../shared/domain";
import type { Channel, ChannelId, ChannelRecord, Connection, ConnectionId, JsonObject, Millis, ConnectorId, Tokens } from "../../shared/domain";
import { encryptJson } from "../crypto";
import { decryptSaved } from "../config/key-check";
import type { Env } from "../env";
import { readBudgetStatuses } from "../budgets/budget-store";
import { createId } from "../ids";
import type { AnyConnector, ConnectedChannel } from "../connector";
import { findConnector } from "../connectors/registry";
import type { SqliteDatabase, Statement } from "../storage/sqlite-database";

const DAY_MS = 86_400_000;

/** A channels row with its best Connection's columns. */
interface ChannelRow {
  id: string;
  connector_id: string;
  platform_user_id: string;
  label: string;
  username: string | null;
  display_name: string | null;
  avatar_url: string | null;
  meta: string;
  created_at: number;
  is_paused: number;
  field_settings: string | null;
  connection_id: string;
  status: Channel["status"];
  reconnect_at: number | null;
  tokens_encrypted: string;
}

/** Every Channel with the Connection it uses: the most recently connected one that doesn't need reconnecting. */
const CHANNELS_WITH_CONNECTION = `
  SELECT ch.*, co.id AS connection_id, co.status, co.reconnect_at, co.tokens_encrypted
  FROM channels ch JOIN connections co ON co.id = (
    SELECT cc.connection_id FROM connection_channels cc JOIN connections c2 ON c2.id = cc.connection_id
    WHERE cc.channel_id = ch.id ORDER BY c2.status = 'active' DESC, c2.connected_at DESC, c2.id DESC LIMIT 1)`;

function toChannel(row: ChannelRow): Channel {
  return {
    id: row.id as ChannelId,
    connectorId: row.connector_id,
    platformUserId: row.platform_user_id,
    label: row.label,
    username: row.username,
    displayName: row.display_name,
    avatarUrl: row.avatar_url,
    status: row.status,
    reconnectAt: row.reconnect_at,
    createdAt: row.created_at,
    isPaused: row.is_paused === 1,
    fieldSettings: row.field_settings ? (JSON.parse(row.field_settings) as FieldSettings) : DEFAULT_FIELD_SETTINGS,
  };
}

/** A Channel as the dashboard sees it, with its remaining Budgets. */
export async function toChannelSummary(db: SqliteDatabase, channel: Channel, now: Millis): Promise<ChannelSummary> {
  const reconnectInDays = channel.reconnectAt === null ? null : Math.max(0, Math.ceil((channel.reconnectAt - now) / DAY_MS));
  const connector = findConnector(channel.connectorId);
  return { ...channel, reconnectInDays, budgets: connector ? await readBudgetStatuses(db, connector, channel.id, now) : [] };
}

/** Every Channel, oldest first. */
export async function listChannels(db: SqliteDatabase): Promise<Channel[]> {
  const { results } = await db.prepare(`${CHANNELS_WITH_CONNECTION} ORDER BY ch.created_at, ch.id`).all<ChannelRow>();
  return results.map(toChannel);
}

function findChannelRow(db: SqliteDatabase, id: ChannelId): Promise<ChannelRow | null> {
  return db.prepare(`${CHANNELS_WITH_CONNECTION} WHERE ch.id = ?`).bind(id).first<ChannelRow>();
}

/** One Channel, or null. */
export async function findChannel(db: SqliteDatabase, id: ChannelId): Promise<Channel | null> {
  const row = await findChannelRow(db, id);
  return row ? toChannel(row) : null;
}

/** One Channel with its best Connection's decrypted login, for the scheduler and Connectors only. */
export async function readChannelRecord(env: Env, id: ChannelId): Promise<ChannelRecord | null> {
  const row = await findChannelRow(env.DB, id);
  if (!row) return null;
  return {
    ...toChannel(row),
    connectionId: row.connection_id as ConnectionId,
    tokens: await decryptSaved<Tokens>(env, row.tokens_encrypted),
    meta: JSON.parse(row.meta) as JsonObject,
  };
}

/** A Connection with its decrypted login, for renewing it. */
export async function readConnectionLogin(env: Env, id: ConnectionId): Promise<{ connection: Connection; tokens: Tokens } | null> {
  const row = await env.DB.prepare("SELECT * FROM connections WHERE id = ?").bind(id).first<ConnectionRow>();
  if (!row) return null;
  return { connection: toConnection(row, []), tokens: await decryptSaved<Tokens>(env, row.tokens_encrypted) };
}

interface ConnectionRow {
  id: string;
  connector_id: string;
  status: Connection["status"];
  reconnect_at: number | null;
  tokens_encrypted: string;
  connected_at: number;
}

function toConnection(row: ConnectionRow, channelIds: ChannelId[]): Connection {
  return { id: row.id as ConnectionId, connectorId: row.connector_id, status: row.status, reconnectAt: row.reconnect_at, connectedAt: row.connected_at, channelIds };
}

/** Every Connection, newest first, with the Channels it reaches. */
export async function listConnections(db: SqliteDatabase): Promise<Connection[]> {
  const [{ results: rows }, { results: links }] = await Promise.all([
    db.prepare("SELECT * FROM connections ORDER BY connected_at DESC, id DESC").all<ConnectionRow>(),
    db.prepare("SELECT cc.connection_id, cc.channel_id FROM connection_channels cc JOIN channels ch ON ch.id = cc.channel_id ORDER BY ch.created_at, ch.id").all<{ connection_id: string; channel_id: string }>(),
  ]);
  return rows.map((row) => toConnection(row, links.filter((l) => l.connection_id === row.id).map((l) => l.channel_id as ChannelId)));
}

/** When the user must connect again: the refresh token's expiry, or the login's own when it can't renew. */
export function findReconnectAt(connector: AnyConnector, tokens: Tokens): Millis | null {
  return connector.tokenRefresh?.canRefresh(tokens) ? tokens.refreshExpiresAt : tokens.expiresAt;
}

/**
 * Saves what one sign-in found as a new Connection reaching those Channels. A Channel seen before (same
 * Connector and network id) keeps its id and label; a new one is labelled with its username. A Connection
 * that needs reconnecting and reaches nothing this one doesn't is replaced by it: that's a reconnect.
 */
export async function saveConnectedChannels(env: Env, connector: AnyConnector, connected: ConnectedChannel[]): Promise<Channel[]> {
  const [first] = connected;
  if (!first) return [];
  const connectionId = createId<ConnectionId>("con");
  const now = Date.now();
  const ids = JSON.stringify(connected.map((c) => c.platformUserId));
  const db = env.DB;
  const upserts = connected.map((c) =>
    db
      .prepare(
        `INSERT INTO channels (id, connector_id, platform_user_id, label, username, display_name, avatar_url, meta, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (connector_id, platform_user_id) DO UPDATE SET
           username = excluded.username, display_name = excluded.display_name, avatar_url = excluded.avatar_url, meta = excluded.meta`,
      )
      .bind(createId("ch"), connector.id, c.platformUserId, c.username ?? c.displayName ?? c.platformUserId, c.username, c.displayName, c.avatarUrl, JSON.stringify(c.meta), now),
  );
  // One sign-in, one login: every channel it lists shares it.
  const tokens = first.tokens;
  const reached = `SELECT id FROM channels WHERE connector_id = ?1 AND platform_user_id IN (SELECT value FROM json_each(?2))`;
  await db.batch([
    ...upserts,
    db
      .prepare("INSERT INTO connections (id, connector_id, status, reconnect_at, tokens_encrypted, token_expires_at, connected_at) VALUES (?, ?, 'active', ?, ?, ?, ?)")
      .bind(connectionId, connector.id, findReconnectAt(connector, tokens), await encryptJson(env.ENCRYPTION_KEY, tokens), tokens.expiresAt, now),
    db.prepare(`INSERT INTO connection_channels (connection_id, channel_id) SELECT ?3, id FROM (${reached})`).bind(connector.id, ids, connectionId),
    // Replaced: dead Connections of this Connector whose every Channel the new one reaches.
    db
      .prepare(
        `DELETE FROM connections WHERE connector_id = ?1 AND status = 'needs_reconnect' AND id != ?3
         AND NOT EXISTS (SELECT 1 FROM connection_channels cc WHERE cc.connection_id = connections.id AND cc.channel_id NOT IN (${reached}))`,
      )
      .bind(connector.id, ids, connectionId),
    db.prepare("DELETE FROM connection_channels WHERE connection_id NOT IN (SELECT id FROM connections)"),
    // Reachable again: their failed Posts can be retried.
    db.prepare(`UPDATE posts SET retry_block = NULL WHERE retry_block = 'needs_reconnect' AND channel_id IN (${reached})`).bind(connector.id, ids),
  ]);
  const { results } = await db.prepare(`${CHANNELS_WITH_CONNECTION} WHERE ch.id IN (${reached}) ORDER BY ch.created_at, ch.id`).bind(connector.id, ids).all<ChannelRow>();
  return results.map(toChannel);
}

/** Stores a Connection's renewed login. */
export async function saveConnectionTokens(env: Env, id: ConnectionId, tokens: Tokens, reconnectAt: Millis | null): Promise<void> {
  await env.DB.prepare("UPDATE connections SET tokens_encrypted = ?, token_expires_at = ?, reconnect_at = ? WHERE id = ?")
    .bind(await encryptJson(env.ENCRYPTION_KEY, tokens), tokens.expiresAt, reconnectAt, id)
    .run();
}

/** What the dashboard may change on a Channel; each left out stays as it is. Validate first. */
export interface ChannelChanges {
  label?: string;
  isPaused?: boolean;
  fieldSettings?: FieldSettings;
}

/** Changes a Channel; returns it, or null when it doesn't exist. */
export async function updateChannel(db: SqliteDatabase, id: ChannelId, changes: ChannelChanges): Promise<Channel | null> {
  const result = await db
    .prepare("UPDATE channels SET label = COALESCE(?, label), is_paused = COALESCE(?, is_paused), field_settings = COALESCE(?, field_settings) WHERE id = ?")
    .bind(changes.label ?? null, changes.isPaused === undefined ? null : Number(changes.isPaused), changes.fieldSettings ? JSON.stringify(changes.fieldSettings) : null, id)
    .run();
  return result.meta.changes > 0 ? findChannel(db, id) : null;
}

/** Marks a Connection as needing a reconnect, as one statement of a batch. Its Channels move to their next Connection. */
export function markConnectionNeedsReconnect(db: SqliteDatabase, id: ConnectionId): Statement {
  return db.prepare("UPDATE connections SET status = 'needs_reconnect' WHERE id = ?").bind(id);
}

/** Removes a Connection and its login; returns the Channels no other Connection reaches, which go too. Null when it didn't exist. */
export async function deleteConnection(db: SqliteDatabase, id: ConnectionId): Promise<Channel[] | null> {
  const orphans = await db
    .prepare(
      `${CHANNELS_WITH_CONNECTION} WHERE ch.id IN (SELECT channel_id FROM connection_channels WHERE connection_id = ?1)
       AND NOT EXISTS (SELECT 1 FROM connection_channels cc WHERE cc.channel_id = ch.id AND cc.connection_id != ?1)`,
    )
    .bind(id)
    .all<ChannelRow>();
  const [deleted] = await db.batch([
    db.prepare("DELETE FROM connections WHERE id = ?").bind(id),
    db.prepare("DELETE FROM connection_channels WHERE connection_id = ?").bind(id),
    db.prepare("DELETE FROM channels WHERE id NOT IN (SELECT channel_id FROM connection_channels)"),
  ]);
  return deleted!.meta.changes > 0 ? orphans.results.map(toChannel) : null;
}

/** How many Channels each Connector has. */
export async function countChannelsByConnector(db: SqliteDatabase): Promise<Map<ConnectorId, number>> {
  const { results } = await db.prepare("SELECT connector_id, COUNT(*) AS n FROM channels GROUP BY connector_id").all<{ connector_id: string; n: number }>();
  return new Map(results.map((r) => [r.connector_id, r.n]));
}
