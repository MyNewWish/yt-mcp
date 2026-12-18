// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** /api/notifications: the dashboard's list, and marking read. */
import { Hono } from "hono";
import type { AppEnv } from "../http/app-env";
import { createErrorResponse } from "../http/errors";
import { readJsonObject } from "../http/field-values";
import { listNotifications, markNotificationsRead } from "../notifications/notification-store";

/** Mounted at /api/notifications, signed in. */
export const notificationRoutes = new Hono<AppEnv>();

notificationRoutes.get("/", async (c) => c.json(await listNotifications(c.env.DB, c.req.query("cursor"))));

notificationRoutes.post("/mark-read", async (c) => {
  const ids = (await readJsonObject(c.req.raw))?.ids;
  const isIdList = Array.isArray(ids) && ids.every((id) => typeof id === "string");
  if (ids !== "all" && !isIdList) return createErrorResponse("validation", 'Send ids as a list of notification ids, or "all".', "ids");
  await markNotificationsRead(c.env.DB, ids as string[] | "all", Date.now());
  return c.body(null, 204);
});
