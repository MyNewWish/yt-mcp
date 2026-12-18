// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * The Worker: sign-in under /auth, the API under /api, networks' sign-ins under /oauth, media, MCP, the
 * 15-minute cron safety net, and the Durable Object classes. Static assets are served by Cloudflare
 * before the Worker runs, with the same security headers (see web's `_headers`).
 */
import { Hono } from "hono";
import { attachActor, deleteOldActivity } from "./activity/activity-log";
import { accountRoutes } from "./api/account-routes";
import { activityRoutes } from "./api/activity-routes";
import { budgetRoutes } from "./api/budget-routes";
import { connectCallbackRoutes } from "./api/connect-callback-routes";
import { mediaApiRoutes, mediaLinkRoutes } from "./api/media-routes";
import { notificationRoutes } from "./api/notification-routes";
import { buildBootstrap } from "./api/bootstrap";
import { postRoutes } from "./api/post-routes";
import { providerRoutes } from "./api/provider-routes";
import { settingsRoutes } from "./api/settings-routes";
import { rearmLostDeliveries } from "./scheduler/run-delivery";
import { sweepMedia } from "./media/media-cleanup";
import { keepLoginsAlive } from "./accounts/token-refresh";
import { publicRoutes } from "./api/public-routes";
import { authRoutes } from "./auth/routes";
import { deleteExpiredSessions, requireSession } from "./auth/sessions";
import { checkConfiguration, logConfigurationProblems } from "./config/configuration-checks";
import { isKeyMismatch, KeyMismatchError } from "./config/key-check";
import { ensureMigrated } from "./db/migrate";
import type { Env } from "./env";
import type { AppEnv } from "./http/app-env";
import { createErrorResponse } from "./http/errors";
import { requireSameOrigin } from "./http/same-origin";
import { addSecurityHeaders } from "./http/security-headers";
import { authorizeRoutes, mcpClientRoutes } from "./mcp/authorize-routes";
import { mcpApiHandler } from "./mcp/mcp-handler";
import { deleteExpiredIdempotencyKeys } from "./mcp/tool-handlers";
import { createEmailNotifier } from "./notifications/email-notifier";
import { sendNotificationEmails } from "./notifications/send-notifications";
import { findOAuthServer } from "./mcp/oauth-server";

export { AccountObject } from "./scheduler/account-object";
export { DeliveryObject } from "./scheduler/delivery-object";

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
signedIn.route("/providers", providerRoutes);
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
  async scheduled(_controller, env) {
    // The key check reads the settings table, so migrate first when there is a database at all.
    if (env.DB) await ensureMigrated(env.DB);
    const problems = await checkConfiguration(env);
    logConfigurationProblems(problems, { isEveryRun: true });
    if (problems.some((problem) => problem.variable === "DB")) return;
    // With a key that can't read saved logins, only the steps that decrypt are skipped: the mismatch
    // Notification must still be emailed.
    const canDecrypt = !problems.some(isKeyMismatch);
    const now = Date.now();
    await deleteExpiredSessions(env.DB, now);
    await deleteExpiredIdempotencyKeys(env.DB, now);
    await deleteOldActivity(env.DB, now);
    if (canDecrypt) await rearmLostDeliveries(env, now);
    await sweepMedia(env, now);
    if (canDecrypt) await keepLoginsAlive(env, now);
    // Last, so Notifications raised by this run's renewals are counted.
    await sendNotificationEmails(env, createEmailNotifier(env), now);
  },
} satisfies ExportedHandler<Env>;
