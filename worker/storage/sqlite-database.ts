// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** The app's database on node:sqlite, over one file: statements bound and run, and batches in one transaction. */
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

interface Result<T = Record<string, unknown>> {
  results: T[];
  success: true;
  meta: { changes: number };
}

export class Statement {
  constructor(
    private readonly db: SqliteDatabase,
    readonly sql: string,
    readonly params: unknown[] = [],
  ) {}

  bind(...params: unknown[]): Statement {
    return new Statement(this.db, this.sql, params);
  }

  async first<T>(): Promise<T | null> {
    return (this.db.execute(this).results[0] as T | undefined) ?? null;
  }

  async all<T>(): Promise<Result<T>> {
    return this.db.execute(this) as Result<T>;
  }

  async run(): Promise<Result> {
    return this.db.execute(this);
  }
}

export class SqliteDatabase {
  readonly sqlite: DatabaseSync;

  /** Opens (or creates) the database file, with write-ahead logging so readers don't wait on writers. */
  constructor(path: string) {
    this.sqlite = new DatabaseSync(path);
    this.sqlite.exec("PRAGMA journal_mode = WAL");
  }

  prepare(sql: string): Statement {
    return new Statement(this, sql);
  }

  /** Runs one statement. Public only for Statement. */
  execute(statement: Statement): Result {
    for (const p of statement.params) {
      if (p === undefined) throw new Error(`An undefined value can't be bound (use null): ${statement.sql}`);
    }
    const prepared = this.sqlite.prepare(statement.sql);
    const params = statement.params as SQLInputValue[];
    if (/^\s*(SELECT|WITH|PRAGMA)\b/i.test(statement.sql) || /\bRETURNING\b/i.test(statement.sql)) {
      return { results: prepared.all(...params).map((r) => ({ ...r })), success: true, meta: { changes: 0 } };
    }
    return { results: [], success: true, meta: { changes: Number(prepared.run(...params).changes) } };
  }

  /** Runs all statements in one transaction, rolled back together on any error. */
  async batch(statements: Statement[]): Promise<Result[]> {
    // An empty batch is a caller's mistake, so it's an error, not a no-op.
    if (statements.length === 0) throw new Error("An empty batch has no statements to run.");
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

  /** Reads rows directly, for housekeeping and test assertions. */
  rows<T>(sql: string, ...params: SQLInputValue[]): T[] {
    return this.sqlite.prepare(sql).all(...params).map((r) => ({ ...r })) as T[];
  }

  close(): void {
    this.sqlite.close();
  }
}
