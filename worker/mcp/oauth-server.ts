// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * The MCP server's OAuth 2.1 side, by workers-oauth-provider: discovery metadata, the token and
 * registration endpoints, and bearer checks on /mcp. Clients register with dynamic registration: Client ID
 * Metadata Documents need Cloudflare's public-internet-only fetch, which Node doesn't have. yt-mcp's own /authorize (authorize-routes.ts)
 * signs the user in with the dashboard sign-in and asks for consent.
 *
 * The issuer and resource are the origin the request arrived at, so one server is made per origin. The
 * library takes plain http only on loopback hosts, so host.docker.internal is served by localhost's
 * server and translated (serveWithOAuth).
 */
import { OAuthProvider } from "@cloudflare/workers-oauth-provider";
import { hashSha256 } from "../crypto";
import type { Env } from "../env";
import type { ExecutionContext } from "../node/cloudflare-workers";

export const MCP_PATH = "/mcp";
export const AUTHORIZE_PATH = "/authorize";
export const TOKEN_PATH = "/oauth/token";
export const REGISTER_PATH = "/oauth/register";

/** Where Docker containers reach this machine: plain http there isn't loopback. */
const DOCKER_HOST = "host.docker.internal";
/** Requests whose URL and body, and answers whose links, are translated between host.docker.internal and localhost. */
const TRANSLATED_PATHS = /^\/(mcp(\/|$)|\.well-known\/|oauth\/(token|register)$)/;
/** Marks an /authorize that started at host.docker.internal, so the client gets that issuer back. */
export const DOCKER_ISSUER_PARAM = "docker_issuer";

/** A day: a revoked client's tokens are deleted at once, and a stolen token doesn't last long. */
const ACCESS_TOKEN_TTL_SECONDS = 86_400;
/** A client stays connected while it's used at least every 30 days. */
const REFRESH_IDLE_TTL_SECONDS = 30 * 86_400;

/** What a grant carries to the MCP handler: who approved it. */
export interface McpProps {
  email: string;
}

/** What a grant's metadata records, readable when listing clients. */
export interface McpGrantMetadata {
  clientName: string;
}

/**
 * The user id grants are stored under: a hash of the email, because the library puts it in
 * authorization codes, which travel in the client's redirect URL.
 */
export async function toGrantUserId(email: string): Promise<string> {
  return `u_${(await hashSha256(`mcp-user:${email.trim().toLowerCase()}`)).slice(0, 32)}`;
}

type Handler = { fetch(request: Request, env: Env, ctx: ExecutionContext): Response | Promise<Response> };

const servers = new Map<string, OAuthProvider<Env>>();

/** The OAuth server for the origin a request arrived at. */
export function findOAuthServer(origin: string, app: Handler, mcp: Handler): OAuthProvider<Env> {
  let server = servers.get(origin);
  if (!server) {
    server = new OAuthProvider<Env>({
      apiRoute: MCP_PATH,
      apiHandler: mcp as never,
      defaultHandler: app as never,
      authorizeEndpoint: AUTHORIZE_PATH,
      tokenEndpoint: TOKEN_PATH,
      clientRegistrationEndpoint: REGISTER_PATH,
      resourceMetadata: { resource: `${origin}${MCP_PATH}`, authorization_servers: [origin], resource_name: "yt-mcp" },
      accessTokenTTL: ACCESS_TOKEN_TTL_SECONDS,
      refreshTokenIdleTTL: REFRESH_IDLE_TTL_SECONDS,
    });
    servers.set(origin, server);
  }
  return server;
}

/** This origin on host.docker.internal: the issuer a client that started there knows. */
export function toDockerOrigin(origin: string): string {
  const url = new URL(origin);
  url.hostname = DOCKER_HOST;
  return url.origin;
}

/** Replaces an origin, plain and URL-encoded. */
function swapOrigin(text: string, from: string, to: string): string {
  return text.replaceAll(from, to).replaceAll(encodeURIComponent(from), encodeURIComponent(to));
}

/**
 * Serves a request through the OAuth server for its origin. host.docker.internal's OAuth and MCP
 * requests are served as localhost on the same port and their answers name host.docker.internal again,
 * so a client in a container sees one issuer and resource; tokens are issued for localhost's resource.
 */
export async function serveWithOAuth(request: Request, env: Env, ctx: ExecutionContext, app: Handler, mcp: Handler): Promise<Response> {
  const url = new URL(request.url);
  if (url.hostname !== DOCKER_HOST) return findOAuthServer(url.origin, app, mcp).fetch(request, env, ctx);
  const loopback = new URL(url.origin);
  loopback.hostname = "localhost";
  const server = findOAuthServer(loopback.origin, app, mcp);
  const toLoopback = (text: string) => swapOrigin(text, url.origin, loopback.origin);
  if (url.pathname === AUTHORIZE_PATH) {
    // The browser signs in and approves on localhost, where Google accepts a plain http callback and the consent cookie is kept.
    const target = new URL(toLoopback(url.href));
    target.searchParams.set(DOCKER_ISSUER_PARAM, "1");
    return Response.redirect(target.href, 302);
  }
  if (!TRANSLATED_PATHS.test(url.pathname)) return server.fetch(request, env, ctx);
  const headers = new Headers(request.headers);
  headers.delete("content-length");
  const body = request.method === "GET" || request.method === "HEAD" ? undefined : toLoopback(await request.text());
  const answer = await server.fetch(new Request(toLoopback(url.href), { method: request.method, headers, body }), env, ctx);
  const answerHeaders = new Headers(answer.headers);
  answerHeaders.delete("content-length");
  for (const name of ["location", "www-authenticate"]) {
    const value = answerHeaders.get(name);
    if (value) answerHeaders.set(name, swapOrigin(value, loopback.origin, url.origin));
  }
  // MCP answers are buffered: this server is stateless, so each stream ends with its one answer.
  const text = answer.body ? swapOrigin(await answer.text(), loopback.origin, url.origin) : null;
  return new Response(text, { status: answer.status, statusText: answer.statusText, headers: answerHeaders });
}
