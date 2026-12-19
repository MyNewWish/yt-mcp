// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** GET /api/bootstrap: everything the dashboard loads on start. */
import type { Bootstrap, Settings } from "../../shared/api";
import { readConfigurationProblems } from "../config/configuration-checks";
import type { Env } from "../env";
import { listChannels, toChannelSummary } from "../channels/channel-store";
import { countUnreadNotifications } from "../notifications/notification-store";
import { readAccessMode, readAllowedEmails, readGitHubClient } from "../auth/setup-store";
import { readSetting, recordInstanceUrl } from "../settings";
import { listConnectorSummaries } from "./connector-routes";

/** The default time zone until the user picks one. */
const DEFAULT_TIMEZONE = "UTC";

/** The instance-wide settings. */
export async function readSettings(env: Env): Promise<Settings> {
  return {
    timezone: (await readSetting(env.DB, "timezone")) ?? DEFAULT_TIMEZONE,
    // Only reachable once someone may get in, so a missing choice is the sign-in that let them.
    accessMode: (await readAccessMode(env.DB)) ?? "sign_in",
    allowedEmails: await readAllowedEmails(env.DB),
    githubClientId: (await readGitHubClient(env))?.clientId ?? null,
  };
}

/** Builds the bootstrap for the signed-in email, or for no one with no sign-in. */
export async function buildBootstrap(env: Env, email: string | null, origin: string): Promise<Bootstrap> {
  await recordInstanceUrl(env.DB, origin);
  return {
    user: email ? { email } : null,
    instanceUrl: origin,
    settings: await readSettings(env),
    connectors: await listConnectorSummaries(env),
    channels: await Promise.all((await listChannels(env.DB)).map((channel) => toChannelSummary(env.DB, channel, Date.now()))),
    unreadNotificationCount: await countUnreadNotifications(env.DB),
    configurationProblems: await readConfigurationProblems(env),
  };
}
