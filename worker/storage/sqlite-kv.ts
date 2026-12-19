// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** workers-oauth-provider's key-value store on an SQLite table: text values, metadata, expiry and prefix listing. */
import type { DatabaseSync } from "node:sqlite";

type GetType = "text" | "json" | "arrayBuffer" | "stream";

interface Row {
  key: string;
  value: string;
  metadata: string | null;
  /** Seconds since the epoch, as KV counts. */
  expiration: number | null;
}

function readType(options: unknown): GetType {
  if (typeof options === "string") return options as GetType;
  return (options as { type?: GetType } | undefined)?.type ?? "text";
}

function convert(value: string, type: GetType): unknown {
  if (type === "json") return JSON.parse(value);
  if (type === "arrayBuffer") return new TextEncoder().encode(value).buffer;
  if (type === "stream") return new Response(value).body;
  return value;
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

export class SqliteKV {
  constructor(private readonly sqlite: DatabaseSync) {
    // Not a migration: the table belongs to this store, whose shape is the library's, not the app's.
    sqlite.exec("CREATE TABLE IF NOT EXISTS oauth_kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, metadata TEXT, expiration INTEGER)");
  }

  private read(key: string): Row | null {
    const row = this.sqlite.prepare("SELECT * FROM oauth_kv WHERE key = ? AND (expiration IS NULL OR expiration > ?)").get(key, nowSeconds());
    return (row as Row | undefined) ?? null;
  }

  async get(key: string, options?: unknown): Promise<unknown> {
    const row = this.read(key);
    return row ? convert(row.value, readType(options)) : null;
  }

  async getWithMetadata(key: string, options?: unknown): Promise<{ value: unknown; metadata: unknown }> {
    const row = this.read(key);
    return row ? { value: convert(row.value, readType(options)), metadata: row.metadata === null ? null : JSON.parse(row.metadata) } : { value: null, metadata: null };
  }

  async put(key: string, value: string | ArrayBuffer | ArrayBufferView, options: { expiration?: number; expirationTtl?: number; metadata?: unknown } = {}): Promise<void> {
    const text = typeof value === "string" ? value : new TextDecoder().decode(value as Uint8Array);
    const expiration = options.expiration ?? (options.expirationTtl !== undefined ? nowSeconds() + options.expirationTtl : null);
    const metadata = options.metadata === undefined ? null : JSON.stringify(options.metadata);
    this.sqlite.prepare("INSERT OR REPLACE INTO oauth_kv (key, value, metadata, expiration) VALUES (?, ?, ?, ?)").run(key, text, metadata, expiration);
  }

  async delete(key: string): Promise<void> {
    this.sqlite.prepare("DELETE FROM oauth_kv WHERE key = ?").run(key);
  }

  /** Keys in order; the cursor is the last key of the page before. */
  async list(options: { prefix?: string; limit?: number; cursor?: string } = {}) {
    const limit = options.limit ?? 1000;
    const rows = this.sqlite
      .prepare("SELECT key, metadata, expiration FROM oauth_kv WHERE substr(key, 1, length(?)) = ? AND key > ? AND (expiration IS NULL OR expiration > ?) ORDER BY key LIMIT ?")
      .all(options.prefix ?? "", options.prefix ?? "", options.cursor ?? "", nowSeconds(), limit + 1) as unknown as Row[];
    const page = rows.slice(0, limit);
    const isComplete = rows.length <= limit;
    return {
      keys: page.map((r) => ({ name: r.key, ...(r.expiration === null ? {} : { expiration: r.expiration }), ...(r.metadata === null ? {} : { metadata: JSON.parse(r.metadata) }) })),
      list_complete: isComplete,
      ...(isComplete ? {} : { cursor: page.at(-1)!.key }),
      cacheStatus: null,
    };
  }
}
