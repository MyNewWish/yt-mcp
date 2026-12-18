// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * The key check: an HMAC of a fixed text under ENCRYPTION_KEY, kept in the settings table, that tells
 * whether the key still matches the saved data. A mismatch raises one Notification until the key
 * matches again. The HMAC reveals nothing about the key.
 */
import { CLOUDFLARE_SECRETS_PATH, type ConfigurationProblem } from "../../shared/api";
import { findEncryptedSample } from "../accounts/encrypted-sample";
import { decryptJson, signText } from "../crypto";
import type { Env } from "../env";
import { raiseNotification } from "../notifications/notification-store";

const KEY_CHECK_PURPOSE = "key-check";
const KEY_CHECK_TEXT = "yt-mcp encryption key check";
/** Settings keys: the stored check, and a marker that the mismatch Notification was raised. */
const KEY_CHECK_SETTING = "encryption_key_check";
const NOTIFIED_SETTING = "encryption_key_mismatch_notified";

const KEY_MISMATCH_MESSAGE = "ENCRYPTION_KEY doesn't match the key your saved logins and Connector App secrets were encrypted with, so yt-mcp can't read them.";
const KEY_MISMATCH_FIX =
  `If it was changed by mistake, put the previous ENCRYPTION_KEY back (Cloudflare dashboard › ${CLOUDFLARE_SECRETS_PATH}) and everything works again. ` +
  "To start over with the new key instead, open Storage & Databases › D1 › yt-mcp › Console, run `DELETE FROM provider_apps; DELETE FROM accounts;`, then save each Connector App and connect each Account again.";

/** Saved data can't be decrypted with the current ENCRYPTION_KEY. */
export class KeyMismatchError extends Error {
  constructor() {
    super(`${KEY_MISMATCH_MESSAGE} ${KEY_MISMATCH_FIX}`);
  }
}

/** Whether a configuration problem is the key mismatch. */
export function isKeyMismatch(problem: ConfigurationProblem): boolean {
  return problem.code === "key_mismatch";
}

/** Decrypts saved data; a failure is reported as a key mismatch (with its one Notification), not a bare OperationError. */
export async function decryptSaved<T>(env: Env, data: string): Promise<T> {
  try {
    return await decryptJson<T>(env.ENCRYPTION_KEY, data);
  } catch {
    await notifyKeyMismatch(env);
    throw new KeyMismatchError();
  }
}

/** Raises the key-mismatch Notification, once until the key matches again. */
async function notifyKeyMismatch(env: Env): Promise<void> {
  const now = Date.now();
  const claim = await env.DB.prepare("INSERT INTO settings (key, value, updated_at) VALUES (?, '1', ?) ON CONFLICT (key) DO NOTHING").bind(NOTIFIED_SETTING, now).run();
  if (!claim.meta.changes) return;
  await raiseNotification(env.DB, {
    kind: "key_mismatch",
    message: KEY_MISMATCH_MESSAGE,
    suggestion: KEY_MISMATCH_FIX,
    postId: null,
    deliveryId: null,
    accountId: null,
    at: now,
  }).run();
}

async function storeKeyCheck(db: D1Database, check: string): Promise<void> {
  await db.batch([
    db
      .prepare("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
      .bind(KEY_CHECK_SETTING, check, Date.now()),
    db.prepare("DELETE FROM settings WHERE key = ?").bind(NOTIFIED_SETTING),
  ]);
}

/**
 * The key-match check. The key check is stored once saved data exists and decrypts (also how
 * instances from v0.1.0 get one); while nothing is saved, any key is fine and the check follows it.
 */
export async function checkKeyMatch(env: Env): Promise<ConfigurationProblem[]> {
  if (!env.DB || !env.ENCRYPTION_KEY) return [];
  const { results } = await env.DB.prepare("SELECT key, value FROM settings WHERE key IN (?, ?)").bind(KEY_CHECK_SETTING, NOTIFIED_SETTING).all<{ key: string; value: string }>();
  const stored = results.find((row) => row.key === KEY_CHECK_SETTING)?.value;
  const wasNotified = results.some((row) => row.key === NOTIFIED_SETTING);
  const current = await signText(env.ENCRYPTION_KEY, KEY_CHECK_PURPOSE, KEY_CHECK_TEXT);
  if (stored === current) {
    if (wasNotified) await storeKeyCheck(env.DB, current);
    return [];
  }
  const sample = await findEncryptedSample(env.DB);
  if (!sample) {
    if (stored !== undefined) await storeKeyCheck(env.DB, current);
    return [];
  }
  if (stored === undefined) {
    const canDecrypt = await decryptJson(env.ENCRYPTION_KEY, sample).then(
      () => true,
      () => false,
    );
    if (canDecrypt) {
      await storeKeyCheck(env.DB, current);
      return [];
    }
  }
  await notifyKeyMismatch(env);
  return [{ code: "key_mismatch", variable: "ENCRYPTION_KEY", severity: "blocking", message: KEY_MISMATCH_MESSAGE, fix: KEY_MISMATCH_FIX }];
}
