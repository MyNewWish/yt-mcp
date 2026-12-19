// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * An MCP client in tests: registers with yt-mcp's OAuth server, is approved by a signed-in owner on the
 * consent page, exchanges the code for a token, and calls tools with it.
 */
import { createPkceChallenge, createRandomToken } from "../crypto";
import type { Env } from "../env";
import worker from "../index";
import { createOwnerCookie, ORIGIN } from "./api-client";
import { createFakeContext } from "./fake-env";

/** Where the test client says its loopback callback listens, as Claude Code does. */
export const MCP_REDIRECT_URI = "http://127.0.0.1:33418/callback";

/** An MCP tool's answer: its JSON result, or the error text the agent sees. */
export type ToolAnswer<T> = { isError: false; value: T } | { isError: true; value: string };

/** Who the client is and where it reaches yt-mcp. */
export interface McpClientInput {
  /** The client_name it registers; "Claude Code" by default. */
  name?: string;
  /** ORIGIN by default. */
  origin?: string;
  /** The approving browser's session cookie; the owner's by default. */
  sessionCookie?: string;
}

/** A started authorization: the consent page's handle, and what the token exchange needs. */
export interface McpAuthorization {
  clientId: string;
  /** The browser's cookies after /authorize, session included. */
  cookie: string;
  handle: string;
  verifier: string;
  /** What /authorize answered: a redirect to the consent page. */
  authorizeResponse: Response;
  /** Where the client reaches yt-mcp. */
  origin: string;
  /** Where the browser approved it: localhost when the client is at host.docker.internal. */
  browserOrigin: string;
}

async function send(env: Env, url: string, init: RequestInit = {}): Promise<Response> {
  return worker.fetch(new Request(url, init), env, createFakeContext());
}

/** The name=value pairs of a response's Set-Cookie headers. */
export function readCookies(response: Response): string {
  return response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0])
    .join("; ");
}

/** Registers a client and opens /authorize in the owner's browser, which lands on the consent page. */
export async function startMcpAuthorization(env: Env, input: McpClientInput = {}): Promise<McpAuthorization> {
  const origin = input.origin ?? ORIGIN;
  const registration = await send(env, `${origin}/oauth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: input.name ?? "Claude Code", redirect_uris: [MCP_REDIRECT_URI], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"] }),
  });
  const { client_id: clientId } = (await registration.json()) as { client_id: string };
  const verifier = createRandomToken();
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: MCP_REDIRECT_URI,
    code_challenge: await createPkceChallenge(verifier),
    code_challenge_method: "S256",
    state: "st4te",
    resource: `${origin}/mcp`,
  });
  let authorizeResponse = await send(env, `${origin}/authorize?${query}`);
  let browserOrigin = origin;
  const location = new URL(authorizeResponse.headers.get("location") ?? "/", origin);
  // host.docker.internal sends the browser to approve on localhost; it follows.
  if (location.pathname === "/authorize") {
    browserOrigin = location.origin;
    authorizeResponse = await send(env, location.href);
  }
  const handle = new URL(authorizeResponse.headers.get("location") ?? "/", browserOrigin).searchParams.get("handle") ?? "";
  const sessionCookie = input.sessionCookie ?? (await createOwnerCookie(env));
  return { clientId, cookie: `${sessionCookie}; ${readCookies(authorizeResponse)}`, handle, verifier, authorizeResponse, origin, browserOrigin };
}

/** The consent page's decision, as the dashboard posts it. */
export function decideConsent(env: Env, authorization: McpAuthorization, decision: "approve" | "deny"): Promise<Response> {
  return send(env, `${authorization.browserOrigin}/api/mcp-consent`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: authorization.browserOrigin, cookie: authorization.cookie },
    body: JSON.stringify({ handle: authorization.handle, decision }),
  });
}

/** Approves the client and exchanges the code it gets back for tokens. */
export async function authorizeMcpClient(env: Env, input: McpClientInput = {}): Promise<{ accessToken: string; clientId: string; redirectTo: string }> {
  const authorization = await startMcpAuthorization(env, input);
  const consent = await decideConsent(env, authorization, "approve");
  if (consent.status !== 200) throw new Error(`consent refused: ${await consent.text()}`);
  const { redirectTo } = (await consent.json()) as { redirectTo: string };
  const token = await send(env, `${authorization.origin}/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: new URL(redirectTo).searchParams.get("code") ?? "",
      redirect_uri: MCP_REDIRECT_URI,
      client_id: authorization.clientId,
      code_verifier: authorization.verifier,
      resource: `${authorization.origin}/mcp`,
    }),
  });
  const { access_token: accessToken } = (await token.json()) as { access_token: string };
  return { accessToken, clientId: authorization.clientId, redirectTo };
}

/** One JSON-RPC request to /mcp with this bearer token. */
export function postMcp(env: Env, accessToken: string | null, body: unknown, origin = ORIGIN): Promise<Response> {
  return send(env, `${origin}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}) },
    body: JSON.stringify(body),
  });
}

/** Calls one tool over JSON-RPC, as Claude Code would; with no sign-in, pass a null token. */
export async function callMcpTool<T>(env: Env, accessToken: string | null, name: string, args: Record<string, unknown>, origin = ORIGIN): Promise<ToolAnswer<T>> {
  const response = await postMcp(env, accessToken, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, origin);
  const text = await response.text();
  // The answer may come as one server-sent event.
  const json = JSON.parse(text.startsWith("{") ? text : /^data: (.*)$/m.exec(text)![1]!) as { result?: { isError?: boolean; content: { text: string }[] }; error?: { message: string } };
  if (!json.result) return { isError: true, value: json.error?.message ?? text };
  const body = json.result.content[0]?.text ?? "";
  return json.result.isError ? { isError: true, value: body } : { isError: false, value: JSON.parse(body) as T };
}
