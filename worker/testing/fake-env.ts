// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * Test doubles for the Worker's bindings (spec, seam 1). D1 runs on node:sqlite with D1's
 * transactional `batch` and its 100-bound-parameter cap; the rest are empty until a ticket needs them.
 */
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { Env } from "../env";
import { ConnectionObject } from "../scheduler/connection-object";
import { PostObject } from "../scheduler/post-object";
import { MaintenanceObject } from "../maintenance/maintenance-object";
import { FakeDurableObjectNamespace } from "./fake-durable-objects";
import { FakeKV } from "./fake-kv";
import { FakeR2Bucket } from "./fake-r2";

/** D1 rejects statements with more bound parameters than this. */
const D1_PARAM_LIMIT = 100;

interface FakeResult<T = Record<string, unknown>> {
  results: T[];
  success: true;
  meta: { changes: number };
}

class FakeStatement {
  constructor(
    private readonly db: FakeD1,
    readonly sql: string,
    readonly params: unknown[] = [],
  ) {}

  bind(...params: unknown[]): FakeStatement {
    return new FakeStatement(this.db, this.sql, params);
  }

  async first<T>(): Promise<T | null> {
    return (this.db.execute(this).results[0] as T | undefined) ?? null;
  }

  async all<T>(): Promise<FakeResult<T>> {
    return this.db.execute(this) as FakeResult<T>;
  }

  async run(): Promise<FakeResult> {
    return this.db.execute(this);
  }
}

/** An in-memory D1Database. */
export class FakeD1 {
  readonly sqlite = new DatabaseSync(":memory:");
  /** Throw from the next statement whose SQL matches, as a D1 outage would. */
  failNext: RegExp | null = null;

  prepare(sql: string): FakeStatement {
    return new FakeStatement(this, sql);
  }

  /** Runs one statement. Public only for FakeStatement. */
  execute(statement: FakeStatement): FakeResult {
    if (this.failNext?.test(statement.sql)) {
      this.failNext = null;
      throw new Error("D1_ERROR: simulated outage");
    }
    if (statement.params.length > D1_PARAM_LIMIT) throw new Error("D1_ERROR: too many SQL variables");
    for (const p of statement.params) {
      if (p === undefined) throw new Error("D1_TYPE_ERROR: Type 'undefined' not supported");
    }
    const prepared = this.sqlite.prepare(statement.sql);
    const params = statement.params as SQLInputValue[];
    if (/^\s*(SELECT|WITH|PRAGMA)\b/i.test(statement.sql) || /\bRETURNING\b/i.test(statement.sql)) {
      return { results: prepared.all(...params).map((r) => ({ ...r })), success: true, meta: { changes: 0 } };
    }
    return { results: [], success: true, meta: { changes: Number(prepared.run(...params).changes) } };
  }

  /** Like D1: all statements in one transaction, rolled back together on any error. */
  async batch(statements: FakeStatement[]): Promise<FakeResult[]> {
    // As real D1 does: an empty batch is an error, not a no-op.
    if (statements.length === 0) throw new Error("D1_ERROR: No SQL statements detected.");
    this.sqlite.exec("BEGIN");
    try {
      const out = statements.map((s) => this.execute(s));
      this.sqlite.exec("COMMIT");
      return out;
    } catch (error) {
      this.sqlite.exec("ROLLBACK");
      throw error;
    }
  }

  /** Reads rows directly, for assertions. */
  rows<T>(sql: string, ...params: SQLInputValue[]): T[] {
    return this.sqlite.prepare(sql).all(...params).map((r) => ({ ...r })) as T[];
  }
}

/** The Env tests get: real classes over in-memory bindings. */
export type FakeEnv = Env & { DB: FakeD1; MEDIA: FakeR2Bucket; POST: FakeDurableObjectNamespace<PostObject>; CONNECTION: FakeDurableObjectNamespace<ConnectionObject>; MAINTENANCE: FakeDurableObjectNamespace<MaintenanceObject> };

/** An Env for tests, with a fresh empty database. */
export function createFakeEnv(): FakeEnv {
  const env: FakeEnv = {
    DB: new FakeD1(),
    MEDIA: new FakeR2Bucket(),
    POST: new FakeDurableObjectNamespace((state) => new PostObject(state, env)),
    CONNECTION: new FakeDurableObjectNamespace((state) => new ConnectionObject(state, env)),
    MAINTENANCE: new FakeDurableObjectNamespace((state) => new MaintenanceObject(state, env)),
    ASSETS: {} as Fetcher,
    OAUTH_KV: new FakeKV() as unknown as KVNamespace,
    ENCRYPTION_KEY: "test-encryption-key-of-32-characters",
  } as unknown as FakeEnv;
  return env;
}

/** An ExecutionContext that runs nothing in the background. */
export function createFakeContext(): ExecutionContext {
  return { waitUntil: () => {}, passThroughOnException: () => {}, props: {} } as unknown as ExecutionContext;
}
