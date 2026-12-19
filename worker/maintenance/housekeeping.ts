// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** Housekeeping: one timer in the server runs every upkeep task at start and then hourly. */
import { keepLoginsAlive } from "../channels/token-refresh";
import { deleteOldActivity } from "../activity/activity-log";
import { deleteExpiredSessions } from "../auth/sessions";
import { checkConfiguration, logConfigurationProblems } from "../config/configuration-checks";
import { isKeyMismatch } from "../config/key-check";
import { ensureMigrated } from "../db/migrate";
import type { Env } from "../env";
import { sweepMedia } from "../media/media-cleanup";
import { ensureEncryptionKey } from "../config/encryption-key";

/** How often housekeeping runs. */
export const HOUSEKEEPING_INTERVAL_MS = 60 * 60_000;

/** Runs every upkeep task once. */
export async function runHousekeeping(env: Env, now: number): Promise<void> {
  // The key check reads the settings table, so migrate first when there is a database at all.
  if (env.DB) await ensureMigrated(env.DB);
  await ensureEncryptionKey(env);
  const problems = await checkConfiguration(env);
  logConfigurationProblems(problems, { isEveryRun: true });
  if (problems.some((problem) => problem.variable === "DB")) return;
  // With a key that can't read saved logins, only the steps that decrypt are skipped.
  const canDecrypt = !problems.some(isKeyMismatch);
  await deleteOldActivity(env.DB, now);
  await deleteExpiredSessions(env.DB, now);
  // The OAuth records' table (see SqliteKV): expired rows already read as missing; this frees their space.
  await env.DB.prepare("DELETE FROM oauth_kv WHERE expiration <= ?").bind(Math.floor(now / 1000)).run();
  await sweepMedia(env, now);
  if (canDecrypt) await keepLoginsAlive(env, now);
}

/** Runs housekeeping now and then every hour; a failed run is logged and the next one runs anyway. */
export function startHousekeeping(env: Env): NodeJS.Timeout {
  const run = () => runHousekeeping(env, Date.now()).catch((error) => console.error("housekeeping failed", error));
  void run();
  return setInterval(run, HOUSEKEEPING_INTERVAL_MS);
}
