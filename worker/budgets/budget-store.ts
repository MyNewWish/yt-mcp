// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * Budgets: what each Channel may still post under its Connector's declared limits and any limit read
 * live from the network. The scheduler asks before an attempt starts and postpones rather than call
 * a network that would refuse.
 */
import type { ChannelId, BudgetAction, BudgetCost, BudgetStatus, ConnectorId } from "../../shared/domain";
import type { RateLimit } from "../../shared/connector-data";
import { findStartOfDay } from "../../shared/wall-time";
import type { AnyConnector, ConnectorContext } from "../connector";

const DAY_MS = 86_400_000;
/** Where "pacific_midnight" limits reset (YouTube's quota). */
const PACIFIC_TIME_ZONE = "America/Los_Angeles";
/** Times the earliest fit is looked for again after moving later, since another limit may then bind. */
const MAX_FIT_ROUNDS = 6;

/** One row of usage in a window. */
interface UsageRow {
  amount: number;
  used_at: number;
}

/** A network_allowances row. */
interface AllowanceRow {
  action: BudgetAction;
  limit_count: number;
  remaining_count: number;
  reset_at: number;
}

/** The most recent reset of a fixed window at or before `at`. */
function findLastReset(limit: RateLimit, at: number): number {
  if (limit.window.kind !== "fixed") return at - limit.windowMs;
  return limit.window.resetsAt === "utc_midnight" ? Math.floor(at / DAY_MS) * DAY_MS : findStartOfDay(at, PACIFIC_TIME_ZONE);
}

/** The next reset of a fixed window after `at`. */
function findNextReset(limit: RateLimit, at: number): number {
  const last = findLastReset(limit, at);
  // A day later, give or take a daylight-saving hour.
  return findLastReset(limit, last + DAY_MS + 3 * 3_600_000);
}

async function listUsage(db: D1Database, connectorId: ConnectorId, channelId: ChannelId, limit: RateLimit, at: number): Promise<UsageRow[]> {
  const scope = limit.scope === "channel" ? "AND channel_id = ?" : "";
  const { results } = await db
    .prepare(`SELECT amount, used_at FROM budget_usage WHERE connector_id = ? ${scope} AND action = ? AND used_at > ? AND used_at <= ? ORDER BY used_at`)
    .bind(...[connectorId, ...(limit.scope === "channel" ? [channelId] : []), limit.action, findLastReset(limit, at) - (limit.window.kind === "fixed" ? 1 : 0), at])
    .all<UsageRow>();
  return results;
}

function sumAmounts(rows: UsageRow[]): number {
  return rows.reduce((total, row) => total + row.amount, 0);
}

/** When a limit next frees room: the oldest use leaving a rolling window, or a fixed window's reset. */
function findResetAt(limit: RateLimit, rows: UsageRow[], at: number): number {
  if (limit.window.kind === "fixed") return findNextReset(limit, at);
  return (rows[0]?.used_at ?? at) + limit.windowMs;
}

/** The earliest time `cost` fits one limit, given its usage at `at`. */
function findFitAt(limit: RateLimit, rows: UsageRow[], cost: number, at: number): number {
  let used = sumAmounts(rows);
  if (used + cost <= limit.limit) return at;
  if (limit.window.kind === "fixed") return findNextReset(limit, at);
  for (const row of rows) {
    used -= row.amount;
    if (used + cost <= limit.limit) return row.used_at + limit.windowMs;
  }
  return at + limit.windowMs;
}

async function listAllowances(db: D1Database, connectorId: ConnectorId, channelId: ChannelId): Promise<AllowanceRow[]> {
  const { results } = await db.prepare("SELECT * FROM network_allowances WHERE connector_id = ? AND channel_id = ?").bind(connectorId, channelId).all<AllowanceRow>();
  return results;
}

/** Every limit's standing for one Channel at `at`: declared limits first, then any the network reported. */
export async function readBudgetStatuses(db: D1Database, connector: AnyConnector, channelId: ChannelId, at: number): Promise<BudgetStatus[]> {
  const declared = await Promise.all(
    connector.rateLimits.map(async (limit): Promise<BudgetStatus> => {
      const rows = await listUsage(db, connector.id, channelId, limit, at);
      const usedCount = sumAmounts(rows);
      return {
        connectorId: connector.id,
        channelId: limit.scope === "channel" ? channelId : null,
        action: limit.action,
        limit: limit.limit,
        usedCount,
        remainingCount: Math.max(0, limit.limit - usedCount),
        resetAt: findResetAt(limit, rows, at),
        source: "declared",
      };
    }),
  );
  const network = (await listAllowances(db, connector.id, channelId))
    .filter((row) => row.reset_at > at)
    .map(
      (row): BudgetStatus => ({
        connectorId: connector.id,
        channelId,
        action: row.action,
        limit: row.limit_count,
        usedCount: row.limit_count - row.remaining_count,
        remainingCount: row.remaining_count,
        resetAt: row.reset_at,
        source: "network",
      }),
    );
  return [...declared, ...network];
}

/** The limit that keeps a post waiting, and until when. */
export interface BudgetFit {
  earliestAt: number;
  /** Null when it fits at the asked time. */
  blockingLimit: RateLimit | null;
}

/** The earliest time at or after `at` that `cost` fits every limit of this Channel. */
export async function findEarliestFit(db: D1Database, connector: AnyConnector, channelId: ChannelId, cost: BudgetCost, at: number): Promise<BudgetFit> {
  const allowances = await listAllowances(db, connector.id, channelId);
  let candidateAt = at;
  let blockingLimit: RateLimit | null = null;
  for (let round = 0; round < MAX_FIT_ROUNDS; round++) {
    let laterAt = candidateAt;
    for (const limit of connector.rateLimits) {
      const amount = cost[limit.action] ?? 0;
      if (amount === 0) continue;
      const fitAt = findFitAt(limit, await listUsage(db, connector.id, channelId, limit, candidateAt), amount, candidateAt);
      if (fitAt > laterAt) [laterAt, blockingLimit] = [fitAt, limit];
    }
    for (const allowance of allowances) {
      const amount = cost[allowance.action] ?? 0;
      if (amount > 0 && allowance.reset_at > candidateAt && allowance.remaining_count < amount && allowance.reset_at > laterAt) laterAt = allowance.reset_at;
    }
    if (laterAt === candidateAt) break;
    candidateAt = laterAt;
  }
  return { earliestAt: candidateAt, blockingLimit: candidateAt === at ? null : blockingLimit };
}

/** Reserves one post when an attempt starts; a statement for the claim's batch. */
export function reservePost(db: D1Database, connectorId: ConnectorId, channelId: ChannelId, deliveryId: string, at: number): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO budget_usage (connector_id, channel_id, delivery_id, action, amount, used_at)
       SELECT ?1, ?2, ?3, 'post', 1, ?4 WHERE EXISTS (SELECT 1 FROM deliveries WHERE id = ?3 AND status = 'running' AND updated_at = ?4)`,
    )
    .bind(connectorId, channelId, deliveryId, at);
}

/** Gives back a failed attempt's post; a statement for the outcome's batch. */
export function releasePost(db: D1Database, deliveryId: string): D1PreparedStatement {
  return db.prepare("DELETE FROM budget_usage WHERE delivery_id = ? AND action = 'post'").bind(deliveryId);
}

/** Records what a Step spent beyond the post itself (uploads, quota units); statements for the outcome's batch. */
export function recordSpending(db: D1Database, connectorId: ConnectorId, channelId: ChannelId, deliveryId: string, spent: BudgetCost, at: number): D1PreparedStatement[] {
  return Object.entries(spent)
    .filter(([action, amount]) => action !== "post" && amount && amount > 0)
    .map(([action, amount]) =>
      db
        .prepare(
          `INSERT INTO budget_usage (connector_id, channel_id, delivery_id, action, amount, used_at)
           SELECT ?1, ?2, ?3, ?4, ?5, ?6 WHERE NOT EXISTS (SELECT 1 FROM budget_usage WHERE delivery_id = ?3 AND action = ?4 AND used_at = ?6)`,
        )
        .bind(connectorId, channelId, deliveryId, action, amount!, at),
    );
}

/**
 * Reads the network's live allowance (Instagram, Threads) when the cached one has reset or was never
 * read: at most once per window. A failed read keeps the cache and doesn't block posting.
 */
export async function refreshNetworkAllowance(db: D1Database, connector: AnyConnector, ctx: ConnectorContext, at: number): Promise<void> {
  if (!connector.readAllowance) return;
  const cached = await listAllowances(db, connector.id, ctx.channel.id);
  if (cached.length > 0 && cached.every((row) => row.reset_at > at)) return;
  try {
    const allowances = await connector.readAllowance(ctx);
    await db.batch(
      allowances.map((a) =>
        db
          .prepare(
            `INSERT INTO network_allowances (connector_id, channel_id, action, limit_count, remaining_count, reset_at, read_at) VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT (connector_id, channel_id, action) DO UPDATE SET limit_count = excluded.limit_count, remaining_count = excluded.remaining_count,
               reset_at = excluded.reset_at, read_at = excluded.read_at`,
          )
          .bind(connector.id, ctx.channel.id, a.action, a.limit, a.remainingCount, a.resetAt, at),
      ),
    );
  } catch (error) {
    console.error(`Couldn't read ${connector.name}'s live limits:`, error);
  }
}

/** "hourly", "daily", or "posting" for other windows, for the reason a Delivery waits. */
export function describeLimitWindow(limit: RateLimit): string {
  if (limit.windowMs === 3_600_000) return "hourly";
  if (limit.windowMs === DAY_MS) return "daily";
  return "posting";
}
