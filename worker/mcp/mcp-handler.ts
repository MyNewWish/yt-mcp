// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * /mcp: the MCP server over Streamable HTTP, stateless (a fresh server per request, nothing kept
 * between calls). workers-oauth-provider has already checked the bearer token; this checks the email
 * that approved the client is still allowed, notes when the client was last used, and serves the tools.
 * Each call of a tool that isn't read-only records one Activity entry, under that email and client.
 */
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import type { NeedsBrowser } from "../../shared/api";
import { buildActor, recordActivity, type Actor } from "../activity/activity-log";
import { isEmailAllowed } from "../auth/allowlist";
import { ensureMigrated } from "../db/migrate";
import type { Env } from "../env";
import { createErrorResponse } from "../http/errors";
import { CONNECTORS } from "../connectors/registry";
import type { McpGrantMetadata, McpProps } from "./oauth-server";
import { TOOL_ACTIVITY, type ToolActivityInput } from "./tool-activity";
import { TOOL_HANDLERS, ToolError, type ToolContext } from "./tool-handlers";
import { buildMcpTools, MCP_TOOL_NAMES, type McpToolName } from "./tools";

/** Last-used times are written at most this often per client, to spare D1 writes. */
const USAGE_WRITE_INTERVAL_MS = 3_600_000;

const SERVER_INFO = { name: "yt-mcp", title: "yt-mcp", version: "1.0.0" };
const INSTRUCTIONS =
  "yt-mcp posts to the user's social accounts. Call list_accounts for account ids, create_media_upload then PUT the file for media, and create_post to draft, schedule or publish. " +
  "When a result has needsBrowser, show the user its url: they must finish that step in the yt-mcp dashboard.";

/** Why a tool call failed, as the agent was told. */
function describeFailure(error: unknown): string {
  return error instanceof ToolError ? error.message : "Unexpected error";
}

function isNeedsBrowser(result: unknown): result is NeedsBrowser {
  return typeof result === "object" && result !== null && "needsBrowser" in result;
}

/**
 * Runs a tool and records its Activity entry when the tool isn't read-only and the call wasn't a replay: failed when it threw or
 * sent the user to the dashboard, with the reason the agent was given.
 */
async function runTool(ctx: ToolContext, name: McpToolName, isReadOnly: boolean, input: unknown): Promise<unknown> {
  const run = TOOL_HANDLERS[name] as (ctx: ToolContext, input: unknown) => Promise<unknown>;
  const describe = TOOL_ACTIVITY[name] as ((input: unknown, result: unknown) => ToolActivityInput) | undefined;
  let isReplay = false;
  const callContext: ToolContext = { ...ctx, markReplayed: () => (isReplay = true) };
  if (isReadOnly || !describe) return run(callContext, input);
  let result: unknown;
  try {
    result = await run(callContext, input);
  } catch (error) {
    await recordActivity(ctx.env.DB, await ctx.readActor(), { ...describe(input, null), outcome: "failed", failure: describeFailure(error) });
    throw error;
  }
  // A replay changed nothing: its entry was written by the call that did.
  if (isReplay) return result;
  const failure = isNeedsBrowser(result) ? result.message : undefined;
  await recordActivity(ctx.env.DB, await ctx.readActor(), { ...describe(input, failure ? null : result), outcome: failure ? "failed" : "ok", failure });
  return result;
}

/** Builds the server for one request, with every tool bound to this caller. */
function buildServer(ctx: ToolContext): McpServer {
  const server = new McpServer(SERVER_INFO, { instructions: INSTRUCTIONS });
  const tools = buildMcpTools(CONNECTORS);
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

/** Notes that a client was used, at most once an hour. */
async function recordUsage(env: Env, email: string, clientId: string, now: number): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO mcp_client_usage (email, client_id, last_used_at) VALUES (?1, ?2, ?3)
     ON CONFLICT (email, client_id) DO UPDATE SET last_used_at = ?3 WHERE last_used_at <= ?4`,
  )
    .bind(email, clientId, now, now - USAGE_WRITE_INTERVAL_MS)
    .run();
}

/** The handler workers-oauth-provider calls for /mcp with a valid token. */
export const mcpApiHandler = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext & { props?: McpProps; auth?: { clientId?: string; userId?: string } }): Promise<Response> {
    const email = ctx.props?.email;
    // The allowlist is checked on every call: removing an email cuts off its clients too.
    if (!email || !isEmailAllowed(env, email)) return createErrorResponse("forbidden", "The email that approved this client is no longer allowed to use yt-mcp.");
    await ensureMigrated(env.DB);
    const clientId = ctx.auth?.clientId;
    if (clientId) await recordUsage(env, email, clientId, Date.now());
    // Only calls that record Activity or sign an upload need the actor, so the grant is read lazily.
    let actor: Promise<Actor> | undefined;
    const readActor = () =>
      (actor ??= (async () => buildActor(request, email, clientId ? { clientId, clientName: await readClientName(env, ctx.auth?.userId, clientId) } : null))());
    const toolContext: ToolContext = { env, origin: new URL(request.url).origin, email, readActor, markReplayed: () => {} };
    return createMcpHandler(() => buildServer(toolContext)).fetch(request);
  },
};
