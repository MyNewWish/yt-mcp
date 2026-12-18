// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** Instance-wide settings, one row per key in the settings table. */

/** The keys the settings table holds. */
export type SettingKey = "instance_url" | "timezone";

/** One setting's value, or null when it was never set. */
export async function readSetting(db: D1Database, key: SettingKey): Promise<string | null> {
  const row = await db.prepare("SELECT value FROM settings WHERE key = ?").bind(key).first<{ value: string }>();
  return row?.value ?? null;
}

/** Sets one setting. */
export async function writeSetting(db: D1Database, key: SettingKey, value: string): Promise<void> {
  await db
    .prepare("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
    .bind(key, value, Date.now())
    .run();
}

/**
 * Records the address people reach this instance at, for links in emails and media URLs. Called only
 * from signed-in requests, so a stranger can't point it elsewhere.
 */
export async function recordInstanceUrl(db: D1Database, origin: string): Promise<void> {
  if ((await readSetting(db, "instance_url")) !== origin) await writeSetting(db, "instance_url", origin);
}
