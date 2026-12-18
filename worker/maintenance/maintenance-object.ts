// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * The upkeep Fanout ran from a cron, run instead from one Durable Object's alarm every 15 minutes:
 * `wrangler dev` never fires cron triggers by itself, but it does fire alarms, also after a restart.
 */
import { DurableObject } from "cloudflare:workers";
import { keepLoginsAlive } from "../accounts/token-refresh";
import { deleteOldActivity } from "../activity/activity-log";
import { deleteExpiredSessions } from "../auth/sessions";
import { checkConfiguration, logConfigurationProblems } from "../config/configuration-checks";
import { isKeyMismatch } from "../config/key-check";
import { ensureMigrated } from "../db/migrate";
import type { Env } from "../env";
import { deleteExpiredIdempotencyKeys } from "../mcp/tool-handlers";
import { sweepMedia } from "../media/media-cleanup";
import { rearmLostDeliveries } from "../scheduler/run-delivery";

/** How often upkeep runs. */
export const MAINTENANCE_INTERVAL_MS = 15 * 60_000;
/** The one object's name. */
export const MAINTENANCE_OBJECT_NAME = "maintenance";

/** Runs every upkeep task once. */
export async function runMaintenance(env: Env, now: number): Promise<void> {
  // The key check reads the settings table, so migrate first when there is a database at all.
  if (env.DB) await ensureMigrated(env.DB);
  const problems = await checkConfiguration(env);
  logConfigurationProblems(problems, { isEveryRun: true });
  if (problems.some((problem) => problem.variable === "DB")) return;
  // With a key that can't read saved logins, only the steps that decrypt are skipped.
  const canDecrypt = !problems.some(isKeyMismatch);
  await deleteExpiredSessions(env.DB, now);
  await deleteExpiredIdempotencyKeys(env.DB, now);
  await deleteOldActivity(env.DB, now);
  if (canDecrypt) await rearmLostDeliveries(env, now);
  await sweepMedia(env, now);
  if (canDecrypt) await keepLoginsAlive(env, now);
}

/** The Durable Object whose alarm runs upkeep. */
export class MaintenanceObject extends DurableObject<Env> {
  /** Sets the first alarm, unless one is already set. */
  async start(): Promise<void> {
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now());
  }

  /** Runs upkeep, then always sets the next alarm, so one failed run doesn't stop the loop. */
  async alarm(): Promise<void> {
    try {
      await runMaintenance(this.env, Date.now());
    } catch (error) {
      console.error("maintenance failed", error);
    } finally {
      await this.ctx.storage.setAlarm(Date.now() + MAINTENANCE_INTERVAL_MS);
    }
  }
}

/** Makes sure upkeep is scheduled; called on every request, since `wrangler dev` has no start hook. */
export async function ensureMaintenance(env: Env): Promise<void> {
  try {
    await env.MAINTENANCE.get(env.MAINTENANCE.idFromName(MAINTENANCE_OBJECT_NAME)).start();
  } catch (error) {
    console.error("couldn't schedule maintenance", error);
  }
}
