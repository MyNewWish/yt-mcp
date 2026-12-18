// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** /api/activity: the Activity. */
import { Hono } from "hono";
import { listActivity } from "../activity/activity-log";
import type { AppEnv } from "../http/app-env";

/** Mounted at /api/activity. */
export const activityRoutes = new Hono<AppEnv>();

activityRoutes.get("/", async (c) => c.json(await listActivity(c.env.DB, c.req.query("cursor"))));
