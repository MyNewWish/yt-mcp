// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** /api/activity: the signed-in user's own Activity. */
import { Hono } from "hono";
import { listActivity } from "../activity/activity-log";
import type { AppEnv } from "../http/app-env";

/** Mounted at /api/activity, signed in. Always filtered by the session's email; it takes no email. */
export const activityRoutes = new Hono<AppEnv>();

activityRoutes.get("/", async (c) => c.json(await listActivity(c.env.DB, c.get("email"), c.req.query("cursor"))));
