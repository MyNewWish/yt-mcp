// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

import type { Migration, MigrationRunner } from "../migrations";
import { MIGRATIONS } from "./migration-list";
import type { SqliteDatabase } from "../storage/sqlite-database";

/** The ledger of applied migrations, one row per file (`d1_migrations`, named as v1's ledger was). */
const CREATE_LEDGER_SQL =
  "CREATE TABLE IF NOT EXISTS d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL)";

/** The file name the ledger records, e.g. `0001_initial.sql`. */
function toFileName(migration: Migration): string {
  return `${String(migration.version).padStart(4, "0")}_${migration.name}.sql`;
}

/**
 * Splits a migration file into statements for one batch. The format is strict (see
 * CLAUDE.md): a statement ends with `;` at the end of a line, `--` comments take whole lines, and no
 * statement holds a `;` inside it, so migrations contain no triggers.
 */
function splitStatements(sql: string): string[] {
  return sql
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(/;\s*$/m)
    .map((statement) => statement.trim())
    .filter(Boolean);
}

/** A MigrationRunner over the database. */
export function createMigrationRunner(db: SqliteDatabase, migrations: readonly Migration[]): MigrationRunner {
  async function readAppliedNames(): Promise<Set<string>> {
    await db.prepare(CREATE_LEDGER_SQL).run();
    const { results } = await db.prepare("SELECT name FROM d1_migrations").all<{ name: string }>();
    return new Set(results.map((row) => row.name));
  }

  async function pending(): Promise<Migration[]> {
    const applied = await readAppliedNames();
    return migrations.filter((migration) => !applied.has(toFileName(migration)));
  }

  async function apply(): Promise<{ applied: Migration[]; current: number }> {
    const applied: Migration[] = [];
    for (const migration of await pending()) {
      const record = db.prepare("INSERT INTO d1_migrations (name) VALUES (?)").bind(toFileName(migration));
      try {
        // One transaction: the schema change and its ledger row land together or not at all.
        await db.batch([...splitStatements(migration.sql).map((statement) => db.prepare(statement)), record]);
        applied.push(migration);
      } catch (error) {
        // Applied by a concurrent run first: our batch failed and rolled back. Anything else is real.
        if (!(await readAppliedNames()).has(toFileName(migration))) throw error;
      }
    }
    const names = await readAppliedNames();
    const current = Math.max(0, ...migrations.filter((m) => names.has(toFileName(m))).map((m) => m.version));
    return { applied, current };
  }

  return { pending, apply };
}

/** Each database's migration run in this process, in flight or finished; absent after a failure. */
const migrationRuns = new WeakMap<SqliteDatabase, Promise<void>>();

/**
 * Brings the database up to date once per process: concurrent callers share one run, and a failed
 * run is forgotten so the next call tries again.
 */
export function ensureMigrated(db: SqliteDatabase): Promise<void> {
  let run = migrationRuns.get(db);
  if (!run) {
    const started = createMigrationRunner(db, MIGRATIONS)
      .apply()
      .then(() => undefined);
    migrationRuns.set(db, started);
    started.catch(() => {
      if (migrationRuns.get(db) === started) migrationRuns.delete(db);
    });
    run = started;
  }
  return run;
}
