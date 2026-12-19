// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** workers-oauth-provider's key-value store on an SQLite table: text values, metadata, expiry and prefix listing. */
import type { DatabaseSync } from "node:sqlite";
import type { Millis } from "../../shared/domain";

interface Row {
  key: string;
  value: string;
  metadata: string | null;
  /** Seconds since the epoch, as KV counts. */
  expiration: number | null;
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

/**
 * The key-value store workers-oauth-provider keeps MCP clients, grants and tokens in, on the `oauth_kv`
 * table: only the calls the library makes (text or JSON values, metadata, expiry, prefix listing).
 */
export class SqliteKV {
  constructor(private readonly sqlite: DatabaseSync) {
    // Not a migration: the table belongs to this store, whose shape is the library's, not the app's.
    sqlite.exec("CREATE TABLE IF NOT EXISTS oauth_kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, metadata TEXT, expiration INTEGER)");
  }

  async get(key: string, options?: { type?: "text" | "json" }): Promise<unknown> {
    const row = this.sqlite.prepare("SELECT value FROM oauth_kv WHERE key = ? AND (expiration IS NULL OR expiration > ?)").get(key, nowSeconds()) as Pick<Row, "value"> | undefined;
    if (!row) return null;
    return options?.type === "json" ? JSON.parse(row.value) : row.value;
  }

  async put(key: string, value: string, options: { expiration?: number; expirationTtl?: number; metadata?: unknown } = {}): Promise<void> {
    const expiration = options.expiration ?? (options.expirationTtl !== undefined ? nowSeconds() + options.expirationTtl : null);
    const metadata = options.metadata === undefined ? null : JSON.stringify(options.metadata);
    this.sqlite.prepare("INSERT OR REPLACE INTO oauth_kv (key, value, metadata, expiration) VALUES (?, ?, ?, ?)").run(key, value, metadata, expiration);
  }

  async delete(key: string): Promise<void> {
    this.sqlite.prepare("DELETE FROM oauth_kv WHERE key = ?").run(key);
  }

  /** Keys in order; the cursor is the last key of the page before. */
  async list(options: { prefix?: string; limit?: number; cursor?: string } = {}) {
    const limit = options.limit ?? 1000;
    const rows = this.sqlite
      .prepare("SELECT key, metadata FROM oauth_kv WHERE substr(key, 1, length(?)) = ? AND key > ? AND (expiration IS NULL OR expiration > ?) ORDER BY key LIMIT ?")
      .all(options.prefix ?? "", options.prefix ?? "", options.cursor ?? "", nowSeconds(), limit + 1) as unknown as Row[];
    const page = rows.slice(0, limit);
    const isComplete = rows.length <= limit;
    return {
      keys: page.map((r) => ({ name: r.key, ...(r.metadata === null ? {} : { metadata: JSON.parse(r.metadata) }) })),
      list_complete: isComplete,
      ...(isComplete ? {} : { cursor: page.at(-1)!.key }),
    };
  }

  /** Frees the space of expired records, which already read as missing; run from housekeeping. */
  deleteExpired(now: Millis): void {
    this.sqlite.prepare("DELETE FROM oauth_kv WHERE expiration <= ?").run(Math.floor(now / 1000));
  }
}
