// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * /mcp: the MCP server over Streamable HTTP, stateless (a fresh server per request, nothing kept
 * between calls). Every request must carry MCP_KEY. Each call of a tool that isn't read-only records
 * one Activity entry under the client, named by its User-Agent.
 */
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import type { NeedsBrowser } from "../../shared/api";
import { buildActor, recordActivity } from "../activity/activity-log";
import { refuseUntilConfigured } from "../config/configuration-checks";
import { ensureMigrated } from "../db/migrate";
import type { Env } from "../env";
import { createErrorResponse } from "../http/errors";
import { hasMcpKey } from "./mcp-key";
import { TOOL_ACTIVITY, type ToolActivityInput } from "./tool-activity";
import { TOOL_HANDLERS, ToolError, type ToolContext } from "./tool-handlers";
import { buildMcpTools, MCP_TOOL_NAMES, type McpToolName } from "./tools";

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
 * The client's name for Activity: the first product in its User-Agent ("claude-code/2.1.0"). MCP sends
 * the client's name only when a session starts, and this server keeps no sessions.
 */
function readClientName(request: Request): string {
  return request.headers.get("user-agent")?.split(" ")[0]?.slice(0, 80) || "MCP client";
}

/** Serves /mcp to a caller with MCP_KEY. */
export async function handleMcp(request: Request, env: Env): Promise<Response> {
  if (!(await hasMcpKey(env, request))) return createErrorResponse("unauthenticated", "Send the MCP key as `Authorization: Bearer <MCP_KEY>`.");
  await ensureMigrated(env.DB);
  const refusal = await refuseUntilConfigured(env);
  if (refusal) return refusal;
  const clientName = readClientName(request);
  const actor = buildActor(request, { clientId: clientName, clientName });
  const toolContext: ToolContext = { env, origin: new URL(request.url).origin, readActor: async () => actor, markReplayed: () => {} };
  return createMcpHandler(() => buildServer(toolContext)).fetch(request);
}
