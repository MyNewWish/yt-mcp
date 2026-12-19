// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * The Activity log in the database: recording what the dashboard or an AI client did, and listing it. Nothing
 * else writes to the activity table.
 */
import type { MiddlewareHandler } from "hono";
import type { ActivityAction, ActivityEntry, ActivityOutcome, ActivitySource, ActivityTarget, ActivityTargetKind, ActivityVia, Page } from "../../shared/api";
import type { Channel, ActivityEntryId, JsonObject, ConnectorId, Millis } from "../../shared/domain";
import type { AppEnv } from "../http/app-env";
import { readRemoteAddress } from "../http/remote-address";
import type { SqliteDatabase } from "../storage/sqlite-database";

/** How long entries are kept before housekeeping deletes them. */
export const ACTIVITY_RETENTION_MS = 90 * 86_400_000;

const PAGE_SIZE = 50;
/** User agents are cut to this many characters. */
const MAX_USER_AGENT_LENGTH = 200;

/** Who did an action and how it arrived: the same for every entry one request writes. */
export type Actor = ActivitySource;

/** What an action did, for record. */
export interface ActivityInput {
  action: ActivityAction;
  /** The target; an id or label left out is stored as null. */
  target?: Pick<ActivityTarget, "kind"> & Partial<ActivityTarget>;
  detail?: JsonObject;
  /** Defaults to ok. */
  outcome?: ActivityOutcome;
  /** A short reason when the outcome is failed. */
  failure?: string;
}

/** An activity row as stored. */
interface ActivityRow {
  id: number;
  at: number;
  email: string | null;
  via: ActivityVia;
  client_id: string | null;
  client_name: string | null;
  action: ActivityAction;
  target_kind: ActivityTargetKind | null;
  target_id: string | null;
  target_label: string | null;
  detail: string | null;
  ip: string | null;
  country: string | null;
  user_agent: string | null;
  outcome: ActivityOutcome;
  failure: string | null;
  /** 1 when the target Post or Channel no longer exists; computed by the list query. */
  is_target_deleted: number;
}

/**
 * The actor for a request that came from the dashboard or an AI client: the IP is the socket's address
 * (there is no country to know), the user agent comes from the request's headers. For MCP, pass the
 * client; pass the signed-in email when there is one.
 */
export function buildActor(request: Request, client: { clientId: string; clientName: string | null } | null = null, email: string | null = null): Actor {
  return {
    email,
    via: client ? "mcp" : "dashboard",
    clientId: client?.clientId ?? null,
    clientName: client?.clientName ?? null,
    ip: readRemoteAddress(request),
    country: null,
    userAgent: request.headers.get("user-agent")?.slice(0, MAX_USER_AGENT_LENGTH) ?? null,
  };
}

/** Middleware for dashboard routes, after requireSession: sets `actor` to the dashboard and the session's email. */
export function attachActor(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    c.set("actor", buildActor(c.req.raw, null, c.get("email")));
    await next();
  };
}

/**
 * Writes one Activity entry. Best-effort: a failed insert is logged and never fails the action that
 * called it, so call it after the action's own change has succeeded.
 */
export async function recordActivity(db: SqliteDatabase, actor: Actor, input: ActivityInput, now = Date.now()): Promise<void> {
  try {
    await db
      .prepare(
        `INSERT INTO activity (at, email, via, client_id, client_name, action, target_kind, target_id, target_label, detail, ip, country, user_agent, outcome, failure)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        now,
        actor.email,
        actor.via,
        actor.clientId,
        actor.clientName,
        input.action,
        input.target?.kind ?? null,
        input.target?.id ?? null,
        input.target?.label ?? null,
        input.detail ? JSON.stringify(input.detail) : null,
        actor.ip,
        actor.country,
        actor.userAgent,
        input.outcome ?? "ok",
        input.failure ?? null,
      )
      .run();
  } catch (error) {
    console.error("activity entry not recorded", input.action, error);
  }
}

/** Records one channel_connect entry per Channel a connection saved, as both ways of connecting do. */
export async function recordChannelsConnected(db: SqliteDatabase, actor: Actor, connectorId: ConnectorId, channels: Channel[]): Promise<void> {
  for (const channel of channels) {
    await recordActivity(db, actor, { action: "channel_connect", target: { kind: "channel", id: channel.id, label: channel.label }, detail: { connectorId } });
  }
}

function toActivityEntry(row: ActivityRow): ActivityEntry {
  return {
    id: String(row.id) as ActivityEntryId,
    at: row.at,
    email: row.email,
    via: row.via,
    clientId: row.client_id,
    clientName: row.client_name,
    action: row.action,
    target: row.target_kind ? { kind: row.target_kind, id: row.target_id, label: row.target_label } : null,
    isTargetDeleted: row.is_target_deleted === 1,
    detail: row.detail ? (JSON.parse(row.detail) as JsonObject) : null,
    ip: row.ip,
    country: row.country,
    userAgent: row.user_agent,
    outcome: row.outcome,
    failure: row.failure,
  };
}

/** Every entry, newest first, a page at a time; the cursor is opaque to callers. */
export async function listActivity(db: SqliteDatabase, cursor: string | undefined): Promise<Page<ActivityEntry>> {
  const beforeId = cursor ? Number(cursor) : Number.MAX_SAFE_INTEGER;
  const { results } = await db
    .prepare(
      `SELECT activity.*, CASE
         WHEN target_id IS NULL THEN 0
         WHEN target_kind = 'post' THEN NOT EXISTS (SELECT 1 FROM posts WHERE posts.id = activity.target_id)
         WHEN target_kind = 'channel' THEN NOT EXISTS (SELECT 1 FROM channels WHERE channels.id = activity.target_id)
         WHEN target_kind = 'connection' THEN NOT EXISTS (SELECT 1 FROM connections WHERE connections.id = activity.target_id)
         ELSE 0 END AS is_target_deleted
       FROM activity WHERE id < ? ORDER BY id DESC LIMIT ?`,
    )
    .bind(Number.isFinite(beforeId) ? beforeId : Number.MAX_SAFE_INTEGER, PAGE_SIZE + 1)
    .all<ActivityRow>();
  const rows = results.slice(0, PAGE_SIZE);
  return { items: rows.map(toActivityEntry), nextCursor: results.length > PAGE_SIZE ? String(rows.at(-1)!.id) : null };
}

/** Deletes entries past the retention period; run from housekeeping, as one statement. */
export async function deleteOldActivity(db: SqliteDatabase, now: Millis): Promise<void> {
  await db.prepare("DELETE FROM activity WHERE at < ?").bind(now - ACTIVITY_RETENTION_MS).run();
}
