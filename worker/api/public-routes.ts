// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** API routes that work with no sign-in and despite blocking configuration problems: setup, which also lists the sign-in choices. */
import { Hono } from "hono";
import { setupRoutes } from "../auth/setup-routes";
import type { AppEnv } from "../http/app-env";

/** The public /api routes. */
export const publicRoutes = new Hono<AppEnv>();

publicRoutes.route("/setup", setupRoutes);
