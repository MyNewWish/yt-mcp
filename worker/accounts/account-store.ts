// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** Accounts in D1. Logins are stored encrypted; nothing here leaves the Worker except AccountSummary. */
import type { AccountSummary } from "../../shared/api";
import type { Account, AccountId, AccountRecord, JsonObject, Millis, ConnectorId, Tokens } from "../../shared/domain";
import { encryptJson } from "../crypto";
import { decryptSaved } from "../config/key-check";
import type { Env } from "../env";
import { readBudgetStatuses } from "../budgets/budget-store";
import { createId } from "../ids";
import type { AnyConnector, ConnectedAccount } from "../connector";
import { findConnector } from "../connectors/registry";

const DAY_MS = 86_400_000;

interface AccountRow {
  id: string;
  provider_id: string;
  platform_user_id: string;
  label: string;
  username: string | null;
  display_name: string | null;
  avatar_url: string | null;
  status: Account["status"];
  reconnect_at: number | null;
  tokens_encrypted: string;
  meta: string;
  created_at: number;
}

function toAccount(row: AccountRow): Account {
  return {
    id: row.id as AccountId,
    connectorId: row.provider_id,
    platformUserId: row.platform_user_id,
    label: row.label,
    username: row.username,
    displayName: row.display_name,
    avatarUrl: row.avatar_url,
    status: row.status,
    reconnectAt: row.reconnect_at,
    createdAt: row.created_at,
  };
}

/** An Account as the dashboard sees it, with its remaining Budgets. */
export async function toAccountSummary(db: D1Database, account: Account, now: Millis): Promise<AccountSummary> {
  const reconnectInDays = account.reconnectAt === null ? null : Math.max(0, Math.ceil((account.reconnectAt - now) / DAY_MS));
  const connector = findConnector(account.connectorId);
  return { ...account, reconnectInDays, budgets: connector ? await readBudgetStatuses(db, connector, account.id, now) : [] };
}

/** Every Account, oldest first. */
export async function listAccounts(db: D1Database): Promise<Account[]> {
  const { results } = await db.prepare("SELECT * FROM accounts ORDER BY created_at, id").all<AccountRow>();
  return results.map(toAccount);
}

function findAccountRow(db: D1Database, id: AccountId): Promise<AccountRow | null> {
  return db.prepare("SELECT * FROM accounts WHERE id = ?").bind(id).first<AccountRow>();
}

/** One Account, or null. */
export async function findAccount(db: D1Database, id: AccountId): Promise<Account | null> {
  const row = await findAccountRow(db, id);
  return row ? toAccount(row) : null;
}

/** One Account with its decrypted login, for the scheduler and Connectors only. */
export async function readAccountRecord(env: Env, id: AccountId): Promise<AccountRecord | null> {
  const row = await findAccountRow(env.DB, id);
  if (!row) return null;
  return { ...toAccount(row), tokens: await decryptSaved<Tokens>(env, row.tokens_encrypted), meta: JSON.parse(row.meta) as JsonObject };
}

/**
 * Saves what a connect flow found. An account connected before (same Connector and network id) keeps its
 * id and label and gets the new login; a new one is labelled with its username.
 */
/** When the user must connect again: the refresh token's expiry, or the login's own when it can't renew. */
export function findReconnectAt(connector: AnyConnector, tokens: Tokens): Millis | null {
  return connector.tokenRefresh?.canRefresh(tokens) ? tokens.refreshExpiresAt : tokens.expiresAt;
}

export async function saveConnectedAccounts(env: Env, connector: AnyConnector, connected: ConnectedAccount[]): Promise<Account[]> {
  const connectorId = connector.id;
  const now = Date.now();
  const statements = await Promise.all(
    connected.map(async (c) =>
      env.DB.prepare(
        `INSERT INTO accounts (id, provider_id, platform_user_id, label, username, display_name, avatar_url, status, reconnect_at, tokens_encrypted, token_expires_at, meta, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?)
         ON CONFLICT (provider_id, platform_user_id) DO UPDATE SET
           username = excluded.username, display_name = excluded.display_name, avatar_url = excluded.avatar_url,
           status = 'active', reconnect_at = excluded.reconnect_at, tokens_encrypted = excluded.tokens_encrypted,
           token_expires_at = excluded.token_expires_at, meta = excluded.meta`,
      ).bind(
        createId("acc"),
        connectorId,
        c.platformUserId,
        c.username ?? c.displayName ?? c.platformUserId,
        c.username,
        c.displayName,
        c.avatarUrl,
        findReconnectAt(connector, c.tokens),
        await encryptJson(env.ENCRYPTION_KEY, c.tokens),
        c.tokens.expiresAt,
        JSON.stringify(c.meta),
        now,
      ),
    ),
  );
  const ids = connected.map((c) => c.platformUserId);
  // Reconnected: its failed Deliveries can be retried again.
  const unblock = env.DB.prepare(
    `UPDATE deliveries SET retry_block = NULL WHERE retry_block = 'needs_reconnect'
     AND account_id IN (SELECT id FROM accounts WHERE provider_id = ? AND platform_user_id IN (SELECT value FROM json_each(?)))`,
  ).bind(connectorId, JSON.stringify(ids));
  await env.DB.batch([...statements, unblock]);
  const { results } = await env.DB.prepare(
    `SELECT * FROM accounts WHERE provider_id = ? AND platform_user_id IN (${ids.map(() => "?").join(", ")}) ORDER BY created_at, id`,
  )
    .bind(connectorId, ...ids)
    .all<AccountRow>();
  return results.map(toAccount);
}

/** Stores a renewed login. */
export async function saveAccountTokens(env: Env, id: AccountId, tokens: Tokens, reconnectAt: Millis | null): Promise<void> {
  await env.DB.prepare("UPDATE accounts SET tokens_encrypted = ?, token_expires_at = ?, reconnect_at = ? WHERE id = ?")
    .bind(await encryptJson(env.ENCRYPTION_KEY, tokens), tokens.expiresAt, reconnectAt, id)
    .run();
}

/** Renames an Account; returns it, or null when it doesn't exist. */
export async function renameAccount(db: D1Database, id: AccountId, label: string): Promise<Account | null> {
  const row = await db.prepare("UPDATE accounts SET label = ? WHERE id = ? RETURNING *").bind(label, id).first<AccountRow>();
  return row ? toAccount(row) : null;
}

/** Marks an Account as needing a reconnect, as one statement of a batch. */
export function markAccountNeedsReconnect(db: D1Database, id: AccountId): D1PreparedStatement {
  return db.prepare("UPDATE accounts SET status = 'needs_reconnect' WHERE id = ?").bind(id);
}

/** Removes an Account; false when it didn't exist. */
export async function deleteAccount(db: D1Database, id: AccountId): Promise<boolean> {
  const result = await db.prepare("DELETE FROM accounts WHERE id = ?").bind(id).run();
  return result.meta.changes > 0;
}

/** How many Accounts each Connector has. */
export async function countAccountsByConnector(db: D1Database): Promise<Map<ConnectorId, number>> {
  const { results } = await db.prepare("SELECT provider_id, COUNT(*) AS n FROM accounts GROUP BY provider_id").all<{ provider_id: string; n: number }>();
  return new Map(results.map((r) => [r.provider_id, r.n]));
}
