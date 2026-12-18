// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * The Worker: sign-in under /auth, the API under /api, networks' sign-ins under /oauth, media, MCP, and
 * the Durable Object classes (upkeep runs from MaintenanceObject's alarm). Static assets are served by Cloudflare
 * before the Worker runs, with the same security headers (see web's `_headers`).
 */
import { Hono } from "hono";
import { attachActor } from "./activity/activity-log";
import { accountRoutes } from "./api/account-routes";
import { activityRoutes } from "./api/activity-routes";
import { budgetRoutes } from "./api/budget-routes";
import { connectCallbackRoutes } from "./api/connect-callback-routes";
import { mediaApiRoutes, mediaLinkRoutes } from "./api/media-routes";
import { notificationRoutes } from "./api/notification-routes";
import { buildBootstrap } from "./api/bootstrap";
import { postRoutes } from "./api/post-routes";
import { connectorRoutes } from "./api/connector-routes";
import { settingsRoutes } from "./api/settings-routes";
import { publicRoutes } from "./api/public-routes";
import { authRoutes } from "./auth/routes";
import { requireSession } from "./auth/sessions";
import { ensureMaintenance } from "./maintenance/maintenance-object";
import { KeyMismatchError } from "./config/key-check";
import { ensureMigrated } from "./db/migrate";
import type { Env } from "./env";
import type { AppEnv } from "./http/app-env";
import { createErrorResponse } from "./http/errors";
import { requireSameOrigin } from "./http/same-origin";
import { addSecurityHeaders } from "./http/security-headers";
import { authorizeRoutes, mcpClientRoutes } from "./mcp/authorize-routes";
import { mcpApiHandler } from "./mcp/mcp-handler";
import { findOAuthServer } from "./mcp/oauth-server";

export { AccountObject } from "./scheduler/account-object";
export { DeliveryObject } from "./scheduler/delivery-object";
export { MaintenanceObject } from "./maintenance/maintenance-object";

const app = new Hono<AppEnv>();

app.use(addSecurityHeaders());
app.use(async (c, next) => {
  // Without D1 there's nothing to migrate; the setup page names the missing binding.
  if (!c.env.DB) return next();
  try {
    await ensureMigrated(c.env.DB);
  } catch (error) {
    console.error("migrations failed", error);
    return createErrorResponse("internal", "The database isn't ready. Try again in a moment.");
  }
  if (c.env.MAINTENANCE) await ensureMaintenance(c.env);
  await next();
});

app.route("/auth", authRoutes);
// Public, but only with a valid signed link.
app.route("/media", mediaLinkRoutes);
// A network's sign-in returns here when connecting an Account.
app.route("/oauth", connectCallbackRoutes);
// An MCP client's sign-in starts here; the dashboard asks for approval.
app.route("/", authorizeRoutes);

app.use("/api/*", requireSameOrigin());
app.route("/api", publicRoutes);

/** Every route below needs a signed-in user, and records Activity under that user. */
const signedIn = new Hono<AppEnv>();
signedIn.use(requireSession());
signedIn.use(attachActor());
signedIn.get("/bootstrap", async (c) => c.json(await buildBootstrap(c.env, c.get("email"), new URL(c.req.url).origin)));
signedIn.route("/connectors", connectorRoutes);
signedIn.route("/accounts", accountRoutes);
signedIn.route("/posts", postRoutes);
signedIn.route("/settings", settingsRoutes);
signedIn.route("/media", mediaApiRoutes);
signedIn.route("/notifications", notificationRoutes);
signedIn.route("/budgets", budgetRoutes);
signedIn.route("/activity", activityRoutes);
signedIn.route("/", mcpClientRoutes);
app.route("/api", signedIn);

app.notFound(() => createErrorResponse("not_found", "No such route."));
app.onError((error) => {
  if (error instanceof KeyMismatchError) return createErrorResponse("key_mismatch", error.message);
  console.error(error);
  return createErrorResponse("internal", "Something went wrong.");
});

/**
 * The Worker's entry: Cloudflare requires it as the default export. Requests pass through the MCP
 * OAuth provider, which serves discovery, tokens and /mcp, and hands everything else to the app.
 */
export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext) {
    return findOAuthServer(new URL(request.url).origin, app, mcpApiHandler).fetch(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
