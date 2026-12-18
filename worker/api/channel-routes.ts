// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** /api/channels: list, rename, and composer hints. Channels go when their last Connection does. */
import { Hono } from "hono";
import { recordActivity } from "../activity/activity-log";
import type { ChannelId } from "../../shared/domain";
import type { ComposerHints } from "../../shared/connector-data";
import { readAppCredentials } from "../channels/connector-app-store";
import { findChannel, listChannels, readChannelRecord, renameChannel, toChannelSummary } from "../channels/channel-store";
import type { AppEnv } from "../http/app-env";
import { createErrorResponse, createConnectorErrorResponse } from "../http/errors";
import { readJsonObject } from "../http/field-values";
import { ConnectorError } from "../connector";
import { findConnector } from "../connectors/registry";

/** Longest label, so the dashboard's chips stay readable. */
const MAX_LABEL_LENGTH = 60;

/** The /api/channels routes */
export const channelRoutes = new Hono<AppEnv>();

channelRoutes.get("/", async (c) => {
  const now = Date.now();
  return c.json(await Promise.all((await listChannels(c.env.DB)).map((a) => toChannelSummary(c.env.DB, a, now))));
});

channelRoutes.patch("/:channelId", async (c) => {
  const id = c.req.param("channelId") as ChannelId;
  const body = await readJsonObject(c.req.raw);
  if (body?.label !== undefined) {
    const label = typeof body.label === "string" ? body.label.trim() : "";
    if (!label || label.length > MAX_LABEL_LENGTH) return createErrorResponse("validation", `A label needs 1 to ${MAX_LABEL_LENGTH} characters.`, "label");
    const renamed = await renameChannel(c.env.DB, id, label);
    if (!renamed) return createErrorResponse("not_found", "No such channel.");
    await recordActivity(c.env.DB, c.get("actor"), { action: "channel_update", target: { kind: "channel", id, label }, detail: { connectorId: renamed.connectorId } });
    return c.json(await toChannelSummary(c.env.DB, renamed, Date.now()));
  }
  const channel = await findChannel(c.env.DB, id);
  if (!channel) return createErrorResponse("not_found", "No such channel.");
  return c.json(await toChannelSummary(c.env.DB, channel, Date.now()));
});

channelRoutes.get("/:channelId/composer-hints", async (c) => {
  const channel = await readChannelRecord(c.env, c.req.param("channelId") as ChannelId);
  const connector = channel ? findConnector(channel.connectorId) : null;
  if (!channel || !connector) return createErrorResponse("not_found", "No such channel.");
  if (channel.status === "needs_reconnect") return createErrorResponse("needs_reconnect", `Reconnect ${channel.label} first.`);
  const defaults: ComposerHints = { notices: [], choicesByOption: {}, disabledOptions: [], maxVideoDurationMs: connector.content.videos.maxDurationMs ?? null };
  if (!connector.loadComposerHints) return c.json(defaults);
  try {
    return c.json(await connector.loadComposerHints({ app: await readAppCredentials(c.env, connector), channel, fetch }));
  } catch (error) {
    if (!(error instanceof ConnectorError)) throw error;
    return createConnectorErrorResponse(error);
  }
});
