// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * Versioned schema migrations, bundled into the Worker and applied on the first request after a deploy.
 * Files use wrangler's naming (NNNN_name.sql) so `wrangler d1 migrations apply` also works by hand.
 */
/** A versioned schema change. */
export interface Migration {
  /** 1, 2, 3 ... in apply order; never reused or edited once released. */
  version: number;
  name: string;
  sql: string;
}

/** Applies pending Migrations once, in order. */
export interface MigrationRunner {
  /** Migrations not yet recorded as applied. */
  pending(): Promise<Migration[]>;
  /**
   * Apply every pending migration in order, each in its own batch, recording it in the migrations table.
   * The ledger row is written in the same transaction as the schema change, and its name is unique: that
   * row is the lock. When another isolate gets there first, this caller's batch rolls back and it moves
   * on, so a migration never runs twice.
   */
  apply(): Promise<{ applied: Migration[]; current: number }>;
}
