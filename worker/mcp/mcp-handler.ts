// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * /mcp: the MCP server over Streamable HTTP, stateless (a fresh server per request, nothing kept
 * between calls). With sign-in, workers-oauth-provider has already checked the bearer token; this checks
 * the email that approved the client is still allowed, and serves the tools. With no sign-in it serves
 * them to anyone. Each call of a tool that isn't read-only records one Activity entry under that email
 * (none without sign-in) and client.
 */
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import type { NeedsBrowser } from "../../shared/api";
import { buildActor, recordActivity, type Actor } from "../activity/activity-log";
import { refuseUntilConfigured } from "../config/configuration-checks";
import { ensureMigrated } from "../db/migrate";
import type { Env } from "../env";
import { createErrorResponse } from "../http/errors";
import { readAllowedEmails } from "../auth/setup-store";
import { MCP_PATH, type McpGrantMetadata, type McpProps } from "./oauth-server";
import { TOOL_ACTIVITY, type ToolActivityInput } from "./tool-activity";
import { TOOL_HANDLERS, ToolError, type ToolContext } from "./tool-handlers";
import { buildMcpTools, MCP_TOOL_NAMES, type McpToolName } from "./tools";
import { ensureEncryptionKey } from "../config/encryption-key";

const SERVER_INFO = { name: "yt-mcp", title: "yt-mcp", version: "1.0.0" };
const INSTRUCTIONS =
  "yt-mcp uploads videos to the user's YouTube channels. Call list_channels for channel ids and the fields each needs, create_media_upload then PUT the video to its URL, " +
  "then post_media to upload it to YouTube, and list_posted_media to follow it. When a result has needsBrowser, show the user its url: they must finish that step in the yt-mcp dashboard.";

/** Why a tool call failed, as the agent was told. */
function describeFailure(error: unknown): string {
  return error instanceof ToolError ? error.message : "Unexpected error";
}

function isNeedsBrowser(result: unknown): result is NeedsBrowser {
  return typeof result === "object" && result !== null && "needsBrowser" in result;
}

/**
 * Runs a tool and records its Activity entry when the tool isn't read-only: failed when it threw or
 * sent the user to the dashboard, with the reason the agent was given.
 */
async function runTool(ctx: ToolContext, name: McpToolName, isReadOnly: boolean, input: unknown): Promise<unknown> {
  const run = TOOL_HANDLERS[name] as (ctx: ToolContext, input: unknown) => Promise<unknown>;
  const describe = TOOL_ACTIVITY[name] as ((input: unknown, result: unknown) => ToolActivityInput) | undefined;
  if (isReadOnly || !describe) return run(ctx, input);
  let result: unknown;
  try {
    result = await run(ctx, input);
  } catch (error) {
    await recordActivity(ctx.env.DB, await ctx.readActor(), { ...describe(input, null), outcome: "failed", failure: describeFailure(error) });
    throw error;
  }
  const failure = isNeedsBrowser(result) ? result.message : undefined;
  await recordActivity(ctx.env.DB, await ctx.readActor(), { ...describe(input, failure ? null : result), outcome: failure ? "failed" : "ok", failure });
  return result;
}

/** Builds the server for one request, with every tool bound to this caller. */
function buildServer(ctx: ToolContext): McpServer {
  const server = new McpServer(SERVER_INFO, { instructions: INSTRUCTIONS });
  const tools = buildMcpTools();
  for (const name of MCP_TOOL_NAMES) {
    const tool = tools[name];
    server.registerTool(name, { title: tool.title, description: tool.description, inputSchema: tool.input, annotations: { title: tool.title, ...tool.annotations } }, (async (input: unknown) => {
      try {
        const result = await runTool(ctx, name, tool.annotations.readOnlyHint, input);
        return { content: [{ type: "text" as const, text: JSON.stringify(result) }] };
      } catch (error) {
        if (error instanceof ToolError) return { isError: true, content: [{ type: "text" as const, text: error.message }] };
        throw error;
      }
    }) as never);
  }
  return server;
}

/**
 * The name the client was approved under, from its grant's metadata; its client ID when that's
 * missing or can't be read, since Activity is best-effort and mustn't fail the call.
 */
async function readClientName(env: Env, userId: string | undefined, clientId: string): Promise<string> {
  if (!userId || !env.OAUTH_PROVIDER) return clientId;
  try {
    let cursor: string | undefined;
    do {
      const page = await env.OAUTH_PROVIDER.listUserGrants(userId, { cursor });
      const grant = page.items.find((item) => item.clientId === clientId);
      if (grant) return (grant.metadata as Partial<McpGrantMetadata> | null)?.clientName ?? clientId;
      cursor = page.cursor;
    } while (cursor);
  } catch (error) {
    console.error("client name not read", error);
  }
  return clientId;
}

/** What workers-oauth-provider hands the handler with a valid token. */
type McpContext = ExecutionContext & { props?: McpProps; auth?: { clientId?: string; userId?: string } };

/** The handler workers-oauth-provider calls for /mcp with a valid token. */
export const mcpApiHandler = {
  async fetch(request: Request, env: Env, ctx: McpContext): Promise<Response> {
    await ensureMigrated(env.DB);
    await ensureEncryptionKey(env);
    const refusal = await refuseUntilConfigured(env);
    if (refusal) return refusal;
    const email = ctx.props?.email;
    // Checked on every call: removing an email cuts off its clients at once. 401 sends the client to sign in again.
    if (!email || !(await readAllowedEmails(env.DB)).includes(email)) {
      const response = createErrorResponse("unauthenticated", "The email that approved this client is no longer allowed to use yt-mcp. Connect it again.");
      const origin = new URL(request.url).origin;
      response.headers.set("www-authenticate", `Bearer error="invalid_token", resource_metadata="${origin}/.well-known/oauth-protected-resource${MCP_PATH}"`);
      return response;
    }
    const clientId = ctx.auth?.clientId ?? "";
    // Only calls that record Activity or sign an upload need the actor, so the grant is read lazily.
    let actor: Promise<Actor> | undefined;
    const readActor = () => (actor ??= (async () => buildActor(request, { clientId, clientName: await readClientName(env, ctx.auth?.userId, clientId) }, email))());
    return serveTools(request, env, readActor);
  },
};

/** Serves one MCP request with every tool bound to this caller. */
function serveTools(request: Request, env: Env, readActor: ToolContext["readActor"]): Promise<Response> {
  const toolContext: ToolContext = { env, origin: new URL(request.url).origin, readActor };
  return createMcpHandler(() => buildServer(toolContext)).fetch(request);
}

/**
 * /mcp with no sign-in: no token, so the client is named by its User-Agent's first product
 * ("claude-code/2.0.1"), and the email is null. The app has already migrated and checked the configuration.
 */
export function handleOpenMcp(request: Request, env: Env): Promise<Response> {
  const clientName = request.headers.get("user-agent")?.split(" ")[0]?.slice(0, 80) || "MCP client";
  const actor = buildActor(request, { clientId: clientName, clientName });
  return serveTools(request, env, async () => actor);
}
