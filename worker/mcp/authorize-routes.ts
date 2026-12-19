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
import type { McpClient, McpConsentInput } from "../../shared/api";
import type { McpClientId } from "../../shared/domain";
import { recordActivity } from "../activity/activity-log";
import { readAllowedEmails } from "../auth/setup-store";
import { encodeBase64Url } from "../crypto";
import type { AppEnv } from "../http/app-env";
import { createErrorResponse } from "../http/errors";
import { readJsonObject } from "../http/field-values";
import { DOCKER_ISSUER_PARAM, toDockerOrigin, toGrantUserId, type McpGrantMetadata, type McpProps } from "./oauth-server";

/** The dashboard page that asks for approval. */
export const CONSENT_PAGE_PATH = "/connect-client";

/**
 * The library's consent cookies are `__Host-` and Secure, which browsers drop on plain http other than
 * localhost (host.docker.internal). On http they travel under this prefix instead, without Secure.
 */
const LIBRARY_COOKIE_PREFIX = "__Host-oauth-";
const PLAIN_HTTP_COOKIE_PREFIX = "yt_mcp_oauth-";

function isPlainHttp(request: Request): boolean {
  return new URL(request.url).protocol === "http:";
}

/** The request's cookies as the library names them; only its headers are kept, which is all the consent helpers read. */
function toLibraryRequest(request: Request): Request {
  const headers = new Headers(request.headers);
  const cookie = headers.get("cookie");
  if (cookie && isPlainHttp(request)) {
    const renamed = cookie.split(/;\s*/).map((part) => (part.startsWith(PLAIN_HTTP_COOKIE_PREFIX) ? `${LIBRARY_COOKIE_PREFIX}${part.slice(PLAIN_HTTP_COOKIE_PREFIX.length)}` : part));
    headers.set("cookie", renamed.join("; "));
  }
  return new Request(request.url, { headers });
}

/** The library's headers with its cookies as the browser can keep them on this origin. */
function toBrowserHeaders(request: Request, headers: Headers): Headers {
  if (!isPlainHttp(request)) return headers;
  const result = new Headers(headers);
  result.delete("set-cookie");
  for (const cookie of headers.getSetCookie()) {
    const renamed = cookie.startsWith(LIBRARY_COOKIE_PREFIX) ? `${PLAIN_HTTP_COOKIE_PREFIX}${cookie.slice(LIBRARY_COOKIE_PREFIX.length)}` : cookie;
    result.append("set-cookie", renamed.replace(/;\s*Secure/i, ""));
  }
  return result;
}

function readHelpers(c: Context<AppEnv>): OAuthHelpers {
  const helpers = c.env.OAUTH_PROVIDER;
  if (!helpers) throw new Error("OAUTH_PROVIDER is missing: requests must pass through the OAuth server.");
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
    let request = await helpers.parseAuthRequest(c.req.raw);
    // Started at host.docker.internal (serveWithOAuth): the client knows that issuer, and checks it comes back.
    if (c.req.query(DOCKER_ISSUER_PARAM)) request = { ...request, issuer: toDockerOrigin(new URL(c.req.url).origin) };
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
    const headers = toBrowserHeaders(c.req.raw, consent.headers);
    headers.set("location", `${CONSENT_PAGE_PATH}?${query}`);
    return new Response(null, { status: 302, headers });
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
  const body = (await readJsonObject(c.req.raw)) as Partial<McpConsentInput> | null;
  if (typeof body?.handle !== "string" || (body.decision !== "approve" && body.decision !== "deny")) {
    return createErrorResponse("validation", "Send the handle and a decision: approve or deny.");
  }
  const request = toLibraryRequest(c.req.raw);
  try {
    if (body.decision === "deny") {
      const denied = await helpers.denyConsent(request, body.handle);
      const { clientName } = await helpers.describeConsent(denied.request);
      await recordActivity(c.env.DB, c.get("actor"), { action: "mcp_client_deny", target: { kind: "mcp_client", id: denied.request.clientId, label: clientName } });
      return Response.json({ redirectTo: denied.redirectTo }, { headers: toJsonHeaders(c.req.raw, denied.headers) });
    }
    const approved = await helpers.approveConsent(request, body.handle);
    const email = c.get("email");
    // With no sign-in there is no /authorize, so no handle; and a grant needs an email.
    if (!email) return createErrorResponse("conflict", "yt-mcp has no sign-in, so AI clients connect without approval.");
    const { clientName } = await helpers.describeConsent(approved.request);
    const props: McpProps = { email };
    const metadata: McpGrantMetadata = { clientName };
    const { redirectTo } = await helpers.completeAuthorization({ request: approved.request, userId: await toGrantUserId(email), metadata, scope: approved.request.scope, props });
    await recordActivity(c.env.DB, c.get("actor"), { action: "mcp_client_approve", target: { kind: "mcp_client", id: approved.request.clientId, label: clientName } });
    return Response.json({ redirectTo }, { headers: toJsonHeaders(c.req.raw, approved.headers) });
  } catch (error) {
    if (error instanceof AuthorizationError) return createErrorResponse("validation", "This approval page expired, was already used, or was opened in another browser. Start connecting again from your AI app.");
    throw error;
  }
});

/** The helpers' headers (cookies) for a JSON answer: the browser navigates itself. */
function toJsonHeaders(request: Request, headers: Headers): Headers {
  const result = toBrowserHeaders(request, headers);
  result.delete("location");
  result.set("content-type", "application/json");
  return result;
}

/** Every approved client of every allowed email, newest first. */
async function listClients(c: Context<AppEnv>): Promise<(McpClient & { userId: string })[]> {
  const helpers = readHelpers(c);
  const clients: (McpClient & { userId: string })[] = [];
  for (const email of await readAllowedEmails(c.env.DB)) {
    let cursor: string | undefined;
    do {
      const page = await helpers.listUserGrants(await toGrantUserId(email), { cursor });
      for (const grant of page.items) {
        clients.push({
          id: grant.id as McpClientId,
          name: (grant.metadata as Partial<McpGrantMetadata> | null)?.clientName ?? grant.clientId,
          oauthClientId: grant.clientId,
          approvedByEmail: email,
          createdAt: grant.createdAt * 1000,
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
