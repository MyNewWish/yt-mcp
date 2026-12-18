// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * Approving an MCP client. GET /authorize checks the client's request, binds a consent handle to this
 * browser, and sends the user to the dashboard's approval page (which signs them in first if needed).
 * That page posts the decision to /api/mcp-consent, and the browser goes back to the client.
 * /api/mcp-clients lists approved clients and revokes them.
 */
import { AuthorizationError, CimdFetchError, type OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import { Hono, type Context } from "hono";
import type { McpClient, McpConsentRequest } from "../../shared/api";
import type { McpClientId } from "../../shared/domain";
import { recordActivity } from "../activity/activity-log";
import { parseEmailList } from "../auth/allowlist";
import { encodeBase64Url } from "../crypto";
import type { AppEnv } from "../http/app-env";
import { createErrorResponse } from "../http/errors";
import { readJsonObject } from "../http/field-values";
import { toGrantUserId, type McpGrantMetadata, type McpProps } from "./oauth-server";

/** The dashboard page that asks for approval. */
export const CONSENT_PAGE_PATH = "/connect-client";

function readHelpers(c: Context<AppEnv>): OAuthHelpers {
  const helpers = c.env.OAUTH_PROVIDER;
  if (!helpers) throw new Error("OAUTH_PROVIDER is missing: requests must pass through the OAuth provider.");
  return helpers;
}

/** A plain error page, for requests that can't safely be sent back to the client. */
function showError(message: string): Response {
  return new Response(`${message}\n\nStart connecting again from your AI app.`, { status: 400, headers: { "content-type": "text/plain; charset=utf-8" } });
}

/** GET /authorize: mounted at the root. */
export const authorizeRoutes = new Hono<AppEnv>();

authorizeRoutes.get("/authorize", async (c) => {
  const helpers = readHelpers(c);
  try {
    const request = await helpers.parseAuthRequest(c.req.raw);
    const details = await helpers.describeConsent(request);
    const consent = await helpers.beginConsent(request);
    // What the page shows. Every string came from the client; React escapes it.
    const shown = {
      clientName: details.clientName,
      clientDomain: details.clientDomain ?? null,
      redirectHost: details.redirectHost,
      isLoopback: details.redirectIsLoopback,
    };
    const query = new URLSearchParams({ handle: consent.handle, client: encodeBase64Url(new TextEncoder().encode(JSON.stringify(shown))) });
    consent.headers.set("location", `${CONSENT_PAGE_PATH}?${query}`);
    return new Response(null, { status: 302, headers: consent.headers });
  } catch (error) {
    if (error instanceof AuthorizationError && error.redirectTo) return Response.redirect(error.redirectTo, 302);
    if (error instanceof AuthorizationError) return showError(error.description);
    if (error instanceof CimdFetchError) return showError("This app couldn't be verified: its client metadata document didn't load.");
    throw error;
  }
});

/** /api/mcp-consent and /api/mcp-clients: signed in. */
export const mcpClientRoutes = new Hono<AppEnv>();

mcpClientRoutes.post("/mcp-consent", async (c) => {
  const helpers = readHelpers(c);
  const body = (await readJsonObject(c.req.raw)) as Partial<McpConsentRequest> | null;
  if (typeof body?.handle !== "string" || (body.decision !== "approve" && body.decision !== "deny")) {
    return createErrorResponse("validation", "Send the handle and a decision: approve or deny.");
  }
  try {
    if (body.decision === "deny") {
      const denied = await helpers.denyConsent(c.req.raw, body.handle);
      const { clientName } = await helpers.describeConsent(denied.request);
      await recordActivity(c.env.DB, c.get("actor"), { action: "mcp_client_deny", target: { kind: "mcp_client", id: denied.request.clientId, label: clientName } });
      return Response.json({ redirectTo: denied.redirectTo }, { headers: withoutLocation(denied.headers) });
    }
    const approved = await helpers.approveConsent(c.req.raw, body.handle);
    const email = c.get("email");
    const { clientName } = await helpers.describeConsent(approved.request);
    const props: McpProps = { email };
    const metadata: McpGrantMetadata = { clientName };
    const { redirectTo } = await helpers.completeAuthorization({ request: approved.request, userId: await toGrantUserId(email), metadata, scope: approved.request.scope, props });
    await recordActivity(c.env.DB, c.get("actor"), { action: "mcp_client_approve", target: { kind: "mcp_client", id: approved.request.clientId, label: clientName } });
    return Response.json({ redirectTo }, { headers: withoutLocation(approved.headers) });
  } catch (error) {
    if (error instanceof AuthorizationError) return createErrorResponse("validation", "This approval page expired, was already used, or was opened in another browser. Start connecting again from your AI app.");
    throw error;
  }
});

/** The helpers' headers (cookies) for a JSON answer: the browser navigates itself. */
function withoutLocation(headers: Headers): Headers {
  const result = new Headers(headers);
  result.delete("location");
  result.set("content-type", "application/json");
  return result;
}

/** Every approved client of every allowed email, newest first. */
async function listClients(c: Context<AppEnv>): Promise<(McpClient & { userId: string })[]> {
  const helpers = readHelpers(c);
  const clients: (McpClient & { userId: string })[] = [];
  for (const email of parseEmailList(c.env.ALLOWED_EMAILS)) {
    const { results: usage } = await c.env.DB.prepare("SELECT client_id, last_used_at FROM mcp_client_usage WHERE email = ?").bind(email).all<{ client_id: string; last_used_at: number }>();
    let cursor: string | undefined;
    do {
      const page = await helpers.listUserGrants(await toGrantUserId(email), { cursor });
      for (const grant of page.items) {
        clients.push({
          id: grant.id as McpClientId,
          name: (grant.metadata as Partial<McpGrantMetadata> | null)?.clientName ?? grant.clientId,
          oauthClientId: grant.clientId,
          authorizedByEmail: email,
          createdAt: grant.createdAt * 1000,
          lastUsedAt: usage.find((u) => u.client_id === grant.clientId)?.last_used_at ?? null,
          userId: grant.userId,
        });
      }
      cursor = page.cursor;
    } while (cursor);
  }
  return clients.sort((a, b) => b.createdAt - a.createdAt);
}

mcpClientRoutes.get("/mcp-clients", async (c) => c.json((await listClients(c)).map(({ userId: _userId, ...client }) => client)));

mcpClientRoutes.delete("/mcp-clients/:mcpClientId", async (c) => {
  const client = (await listClients(c)).find((item) => item.id === c.req.param("mcpClientId"));
  if (!client) return createErrorResponse("not_found", "No such client. It may already be revoked.");
  // Revoking the grant deletes its tokens too: the client is refused from its next call.
  await readHelpers(c).revokeGrant(client.id, client.userId);
  await recordActivity(c.env.DB, c.get("actor"), { action: "mcp_client_revoke", target: { kind: "mcp_client", id: client.oauthClientId, label: client.name } });
  return c.body(null, 204);
});
