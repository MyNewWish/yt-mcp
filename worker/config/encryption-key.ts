// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * Where ENCRYPTION_KEY comes from: the environment when it's set, otherwise a key yt-mcp made on its
 * first start and keeps in the settings table. It then protects a copied database, not someone holding
 * the whole data volume, which nothing but the owner can reach.
 */
import { createRandomToken } from "../crypto";
import type { Env } from "../env";

const KEY_SETTING = "encryption_key";

/** Sets env.ENCRYPTION_KEY, making and saving a key the first time. Call after migrating, before any encryption. */
export async function ensureEncryptionKey(env: Env): Promise<void> {
  if (env.ENCRYPTION_KEY || !env.DB) return;
  const made = createRandomToken();
  // Two first requests at once: the first insert wins and both read it.
  await env.DB.prepare("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO NOTHING").bind(KEY_SETTING, made, Date.now()).run();
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = ?").bind(KEY_SETTING).first<{ value: string }>();
  env.ENCRYPTION_KEY = row!.value;
}
