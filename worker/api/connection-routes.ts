// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** /api/connections: the sign-ins behind the Channels, and disconnecting one. */
import { Hono } from "hono";
import type { ConnectionId } from "../../shared/domain";
import { recordActivity } from "../activity/activity-log";
import { deleteConnection, listConnections } from "../channels/channel-store";
import { findConnector } from "../connectors/registry";
import type { AppEnv } from "../http/app-env";
import { createErrorResponse } from "../http/errors";
import { stopChannelDeliveries } from "../scheduler/run-delivery";

/** The /api/connections routes */
export const connectionRoutes = new Hono<AppEnv>();

connectionRoutes.get("/", async (c) => c.json(await listConnections(c.env.DB)));

connectionRoutes.delete("/:connectionId", async (c) => {
  const connectionId = c.req.param("connectionId") as ConnectionId;
  const connection = (await listConnections(c.env.DB)).find((x) => x.id === connectionId);
  if (!connection) return createErrorResponse("not_found", "No such connection.");
  const removed = (await deleteConnection(c.env.DB, connectionId)) ?? [];
  for (const channel of removed) await stopChannelDeliveries(c.env, channel.id, "The channel was disconnected.");
  const label = `${findConnector(connection.connectorId)?.name ?? connection.connectorId} sign-in`;
  await recordActivity(c.env.DB, c.get("actor"), {
    action: "connection_remove",
    target: { kind: "connection", id: connectionId, label },
    detail: { connectorId: connection.connectorId, removedChannelIds: removed.map((ch) => ch.id) },
  });
  return c.body(null, 204);
});
