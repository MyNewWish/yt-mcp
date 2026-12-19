// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * The Worker: the API under /api, networks' sign-ins under /oauth, media, MCP at /mcp behind OAuth, and
 * the Durable Object classes (upkeep runs from MaintenanceObject's alarm). It answers only requests
 * addressed to this machine; the dashboard's API and approving MCP clients need a signed-in allowed
 * email (/auth). Static assets are served by Cloudflare before the Worker runs, with the same security
 * headers (see web's `_headers`).
 */
import { Hono } from "hono";
import { attachActor } from "./activity/activity-log";
import { channelRoutes } from "./api/channel-routes";
import { connectionRoutes } from "./api/connection-routes";
import { activityRoutes } from "./api/activity-routes";
import { connectCallbackRoutes } from "./api/connect-callback-routes";
import { mediaApiRoutes, mediaLinkRoutes } from "./api/media-routes";
import { notificationRoutes } from "./api/notification-routes";
import { buildBootstrap } from "./api/bootstrap";
import { postRoutes } from "./api/post-routes";
import { connectorRoutes } from "./api/connector-routes";
import { settingsRoutes } from "./api/settings-routes";
import { publicRoutes } from "./api/public-routes";
import { ensureMaintenance } from "./maintenance/maintenance-object";
import { KeyMismatchError } from "./config/key-check";
import { refuseUntilConfigured } from "./config/configuration-checks";
import { ensureMigrated } from "./db/migrate";
import type { Env } from "./env";
import type { AppEnv } from "./http/app-env";
import { createErrorResponse } from "./http/errors";
import { requireSameOrigin } from "./http/same-origin";
import { addSecurityHeaders } from "./http/security-headers";
import { authorizeRoutes, mcpClientRoutes } from "./mcp/authorize-routes";
import { mcpApiHandler } from "./mcp/mcp-handler";
import { serveWithOAuth } from "./mcp/oauth-server";
import { isLocalRequest } from "./http/local-host";
import { ensureEncryptionKey } from "./config/encryption-key";
import { reopenSetupIfAsked } from "./auth/setup-store";
import { requireSession } from "./auth/sessions";
import { authRoutes } from "./auth/sign-in-routes";

export { ConnectionObject } from "./scheduler/connection-object";
export { PostObject } from "./scheduler/post-object";
export { MaintenanceObject } from "./maintenance/maintenance-object";

const app = new Hono<AppEnv>();

app.use(addSecurityHeaders());
app.use(async (c, next) => {
  // Without D1 there's nothing to migrate; the setup page names the missing binding.
  if (c.env.DB) {
    try {
      await ensureMigrated(c.env.DB);
      await ensureEncryptionKey(c.env);
      await reopenSetupIfAsked(c.env);
    } catch (error) {
      console.error("migrations failed", error);
      return createErrorResponse("internal", "The database isn't ready. Try again in a moment.");
    }
    if (c.env.MAINTENANCE) await ensureMaintenance(c.env);
  }
  if (!c.req.path.startsWith("/api/setup")) {
    const refusal = await refuseUntilConfigured(c.env);
    if (refusal) return refusal;
  }
  await next();
});

// Public, but only with a valid signed link.
app.route("/media", mediaLinkRoutes);
// A network's sign-in returns here when connecting a Channel.
app.route("/oauth", connectCallbackRoutes);
// An MCP client's sign-in starts here; the dashboard asks for approval.
app.route("/", authorizeRoutes);

app.use("/api/*", requireSameOrigin());
app.use("/auth/*", requireSameOrigin());
// Sign-in with Google or GitHub, and sign-out.
app.route("/auth", authRoutes);
app.route("/api", publicRoutes);

/** The dashboard's API: needs a session; records Activity under the dashboard and the signed-in email. */
const dashboard = new Hono<AppEnv>();
dashboard.use(requireSession());
dashboard.use(attachActor());
dashboard.get("/bootstrap", async (c) => c.json(await buildBootstrap(c.env, c.get("email"), new URL(c.req.url).origin)));
dashboard.route("/connectors", connectorRoutes);
dashboard.route("/channels", channelRoutes);
dashboard.route("/connections", connectionRoutes);
dashboard.route("/posts", postRoutes);
dashboard.route("/settings", settingsRoutes);
dashboard.route("/media", mediaApiRoutes);
dashboard.route("/notifications", notificationRoutes);
dashboard.route("/activity", activityRoutes);
dashboard.route("/", mcpClientRoutes);
app.route("/api", dashboard);

app.notFound(() => createErrorResponse("not_found", "No such route."));
app.onError((error) => {
  if (error instanceof KeyMismatchError) return createErrorResponse("key_mismatch", error.message);
  console.error(error);
  return createErrorResponse("internal", "Something went wrong.");
});

/**
 * The Worker's entry: Cloudflare requires it as the default export. Requests pass through the MCP OAuth
 * server, which serves discovery, tokens and /mcp, and hands everything else to the app. Without
 * OAUTH_KV the app alone answers, refusing everything but the setup page, which names the binding.
 */
export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext) {
    if (!isLocalRequest(request)) return createErrorResponse("forbidden", "yt-mcp only answers requests to localhost, 127.0.0.1 or host.docker.internal.");
    if (!env.OAUTH_KV) return app.fetch(request, env, ctx);
    return serveWithOAuth(request, env, ctx, app, mcpApiHandler);
  },
} satisfies ExportedHandler<Env>;
