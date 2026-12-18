// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** GET /api/bootstrap: everything the dashboard loads on start. */
import type { Bootstrap, Settings } from "../../shared/api";
import { readConfigurationProblems } from "../config/configuration-checks";
import type { Env } from "../env";
import { listAccounts, toAccountSummary } from "../accounts/account-store";
import { countUnreadNotifications } from "../notifications/notification-store";
import { readSetting, recordInstanceUrl } from "../settings";
import { listConnectorSummaries } from "./connector-routes";

/** The default time zone until the user picks one. */
const DEFAULT_TIMEZONE = "UTC";

/** The instance-wide settings. */
export async function readSettings(env: Env): Promise<Settings> {
  return { timezone: (await readSetting(env.DB, "timezone")) ?? DEFAULT_TIMEZONE };
}

/** Builds the bootstrap for a signed-in user. */
export async function buildBootstrap(env: Env, email: string, origin: string): Promise<Bootstrap> {
  await recordInstanceUrl(env.DB, origin);
  return {
    user: { email },
    instanceUrl: origin,
    settings: await readSettings(env),
    connectors: await listConnectorSummaries(env),
    accounts: await Promise.all((await listAccounts(env.DB)).map((account) => toAccountSummary(env.DB, account, Date.now()))),
    unreadNotificationCount: await countUnreadNotifications(env.DB),
    configurationProblems: await readConfigurationProblems(env),
  };
}
