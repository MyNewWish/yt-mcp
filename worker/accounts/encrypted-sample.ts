// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** Whether anything is saved under ENCRYPTION_KEY yet: an Account's login or a Connector App's values. */

/** One saved encrypted value from the Account or Connector App store, or null when nothing is saved yet. */
export async function findEncryptedSample(db: D1Database): Promise<string | null> {
  const row = await db
    .prepare("SELECT tokens_encrypted AS data FROM accounts UNION ALL SELECT values_encrypted AS data FROM provider_apps LIMIT 1")
    .first<{ data: string }>();
  return row?.data ?? null;
}
