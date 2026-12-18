// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** GET /api/bootstrap: everything the dashboard loads on start. */
import type { Bootstrap, EmailStatus, Settings } from "../../shared/api";
import { parseEmailList } from "../auth/allowlist";
import { readConfigurationProblems } from "../config/configuration-checks";
import type { Env } from "../env";
import { listAccounts, toAccountSummary } from "../accounts/account-store";
import { countUnreadNotifications } from "../notifications/notification-store";
import { readSetting, recordInstanceUrl } from "../settings";
import { listProviderSummaries } from "./provider-routes";
import { readMediaStorage } from "../media/storage-limit";

/** The default time zone until the user picks one. */
const DEFAULT_TIMEZONE = "UTC";

/** Whether optional email is on: it needs both the EMAIL binding and EMAIL_FROM. */
export function readEmailStatus(env: Env): EmailStatus {
  const isConfigured = Boolean(env.EMAIL && env.EMAIL_FROM);
  return {
    isConfigured,
    from: isConfigured ? (env.EMAIL_FROM ?? null) : null,
    recipients: parseEmailList(env.NOTIFY_EMAILS || env.ALLOWED_EMAILS),
  };
}

/** The instance-wide settings. */
export async function readSettings(env: Env): Promise<Settings> {
  return { timezone: (await readSetting(env.DB, "timezone")) ?? DEFAULT_TIMEZONE, email: readEmailStatus(env), mediaStorage: await readMediaStorage(env) };
}

/** Builds the bootstrap for a signed-in user. */
export async function buildBootstrap(env: Env, email: string, origin: string): Promise<Bootstrap> {
  await recordInstanceUrl(env.DB, origin);
  return {
    user: { email },
    instanceUrl: origin,
    settings: await readSettings(env),
    providers: await listProviderSummaries(env),
    accounts: await Promise.all((await listAccounts(env.DB)).map((account) => toAccountSummary(env.DB, account, Date.now()))),
    unreadNotificationCount: await countUnreadNotifications(env.DB),
    configurationProblems: await readConfigurationProblems(env),
  };
}
