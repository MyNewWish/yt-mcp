// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** An in-memory Workers KV: values, metadata, expiry by the (fakeable) clock, and prefix listing. */

interface Entry {
  value: string;
  metadata: unknown;
  /** Seconds since the epoch, as KV counts. */
  expiration?: number;
}

type GetType = "text" | "json" | "arrayBuffer" | "stream";

function readType(options: unknown): GetType {
  if (typeof options === "string") return options as GetType;
  return ((options as { type?: GetType } | undefined)?.type ?? "text") as GetType;
}

function convert(value: string, type: GetType): unknown {
  if (type === "json") return JSON.parse(value);
  if (type === "arrayBuffer") return new TextEncoder().encode(value).buffer;
  if (type === "stream") return new Response(value).body;
  return value;
}

export class FakeKV {
  readonly entries = new Map<string, Entry>();

  private read(key: string): Entry | null {
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (entry.expiration !== undefined && entry.expiration * 1000 <= Date.now()) {
      this.entries.delete(key);
      return null;
    }
    return entry;
  }

  async get(key: string, options?: unknown): Promise<unknown> {
    const entry = this.read(key);
    return entry ? convert(entry.value, readType(options)) : null;
  }

  async getWithMetadata(key: string, options?: unknown): Promise<{ value: unknown; metadata: unknown }> {
    const entry = this.read(key);
    return entry ? { value: convert(entry.value, readType(options)), metadata: entry.metadata ?? null } : { value: null, metadata: null };
  }

  async put(key: string, value: string | ArrayBuffer | ArrayBufferView, options: { expiration?: number; expirationTtl?: number; metadata?: unknown } = {}): Promise<void> {
    const text = typeof value === "string" ? value : new TextDecoder().decode(value as ArrayBuffer);
    const expiration = options.expiration ?? (options.expirationTtl !== undefined ? Math.floor(Date.now() / 1000) + options.expirationTtl : undefined);
    this.entries.set(key, { value: text, metadata: options.metadata, expiration });
  }

  async delete(key: string): Promise<void> {
    this.entries.delete(key);
  }

  async list(options: { prefix?: string; limit?: number; cursor?: string } = {}) {
    const names = [...this.entries.keys()].filter((name) => name.startsWith(options.prefix ?? "") && this.read(name)).sort();
    const start = options.cursor ? Number(options.cursor) : 0;
    const limit = options.limit ?? 1000;
    const page = names.slice(start, start + limit);
    const isComplete = start + limit >= names.length;
    return {
      keys: page.map((name) => ({ name, expiration: this.entries.get(name)!.expiration, metadata: this.entries.get(name)!.metadata })),
      list_complete: isComplete,
      ...(isComplete ? {} : { cursor: String(start + limit) }),
      cacheStatus: null,
    };
  }
}
