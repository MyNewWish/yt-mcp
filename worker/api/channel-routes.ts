// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** /api/channels: list, rename, pause, Field settings, and composer hints. Channels go when their last Connection does. */
import { Hono } from "hono";
import { recordActivity } from "../activity/activity-log";
import type { ChannelId } from "../../shared/domain";
import type { ComposerHints } from "../../shared/connector-data";
import { readAppCredentials } from "../channels/connector-app-store";
import { findChannel, listChannels, readChannelRecord, toChannelSummary, updateChannel, type ChannelChanges } from "../channels/channel-store";
import { parseFieldSettings } from "../channels/field-settings";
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
  const channel = await findChannel(c.env.DB, id);
  const connector = channel ? findConnector(channel.connectorId) : null;
  if (!channel || !connector) return createErrorResponse("not_found", "No such channel.");
  const body = (await readJsonObject(c.req.raw)) ?? {};
  const changes: ChannelChanges = {};
  if (body.label !== undefined) {
    const label = typeof body.label === "string" ? body.label.trim() : "";
    if (!label || label.length > MAX_LABEL_LENGTH) return createErrorResponse("validation", `A label needs 1 to ${MAX_LABEL_LENGTH} characters.`, "label");
    changes.label = label;
  }
  if (body.isPaused !== undefined) {
    if (typeof body.isPaused !== "boolean") return createErrorResponse("validation", "isPaused is true or false.", "isPaused");
    changes.isPaused = body.isPaused;
  }
  if (body.fieldSettings !== undefined) {
    const parsed = parseFieldSettings(connector, body.fieldSettings);
    if ("problem" in parsed) return createErrorResponse("validation", parsed.problem.message, parsed.problem.field);
    changes.fieldSettings = parsed.settings;
  }
  const changed = Object.keys(changes);
  if (changed.length === 0) return c.json(await toChannelSummary(c.env.DB, channel, Date.now()));
  const updated = (await updateChannel(c.env.DB, id, changes))!;
  await recordActivity(c.env.DB, c.get("actor"), {
    action: "channel_update",
    target: { kind: "channel", id, label: updated.label },
    detail: { connectorId: updated.connectorId, changed, ...(changes.isPaused === undefined ? {} : { isPaused: changes.isPaused }) },
  });
  return c.json(await toChannelSummary(c.env.DB, updated, Date.now()));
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
