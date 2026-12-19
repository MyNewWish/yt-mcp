// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

import type { SqliteDatabase } from "../storage/sqlite-database";

/** Whether anything is saved under ENCRYPTION_KEY yet: a Channel's login or a Connector App's values. */

/** One saved encrypted value from the Channel or Connector App store, or null when nothing is saved yet. */
export async function findEncryptedSample(db: SqliteDatabase): Promise<string | null> {
  const row = await db
    .prepare("SELECT tokens_encrypted AS data FROM connections UNION ALL SELECT values_encrypted AS data FROM connector_apps LIMIT 1")
    .first<{ data: string }>();
  return row?.data ?? null;
}
