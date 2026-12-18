// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** /api/budgets: whether Posts would fit their Channels' Budgets, so the composer can warn first. */
import { Hono } from "hono";
import type { ChannelId, BudgetCheck } from "../../shared/domain";
import { findChannel } from "../channels/channel-store";
import { findEarliestFit, readBudgetStatuses } from "../budgets/budget-store";
import type { Env } from "../env";
import type { AppEnv } from "../http/app-env";
import { createErrorResponse } from "../http/errors";
import { readJsonObject } from "../http/field-values";
import { findConnector } from "../connectors/registry";

/** Whether one post to each Channel at `at` fits its Budgets; null when a Channel doesn't exist. */
export async function checkBudgets(env: Env, channelIds: readonly ChannelId[], at: number): Promise<BudgetCheck[] | null> {
  const checks: BudgetCheck[] = [];
  for (const channelId of channelIds) {
    const channel = await findChannel(env.DB, channelId);
    const connector = channel ? findConnector(channel.connectorId) : null;
    if (!channel || !connector) return null;
    const fit = await findEarliestFit(env.DB, connector, channelId, { post: 1 }, at);
    checks.push({ channelId, at, isWithinBudget: fit.earliestAt <= at, earliestAt: fit.earliestAt, statuses: await readBudgetStatuses(env.DB, connector, channelId, at) });
  }
  return checks;
}

/** Mounted at /api/budgets. */
export const budgetRoutes = new Hono<AppEnv>();

budgetRoutes.post("/check", async (c) => {
  const body = await readJsonObject(c.req.raw);
  const channelIds = Array.isArray(body?.channelIds) ? [...new Set(body.channelIds.filter((id): id is string => typeof id === "string"))] : null;
  const at = typeof body?.at === "number" && Number.isFinite(body.at) ? Math.max(body.at, Date.now()) : null;
  if (!channelIds || channelIds.length > 50) return createErrorResponse("validation", "Send up to 50 channelIds.", "channelIds");
  if (at === null) return createErrorResponse("validation", "Send the time to check as milliseconds.", "at");
  const checks = await checkBudgets(c.env, channelIds as ChannelId[], at);
  return checks ? c.json(checks) : createErrorResponse("not_found", "One of those channels no longer exists.", "channelIds");
});
