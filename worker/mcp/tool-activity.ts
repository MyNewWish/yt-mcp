// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * The Activity entry each state-changing MCP tool records, with the same actions and detail a
 * dashboard action records, so both read alike. The runner in mcp-handler.ts adds the outcome.
 */
import type { ActivityInput } from "../activity/activity-log";
import type { McpInput, McpResults, McpToolName } from "./tools";

/** What a tool call did, without its outcome. */
export type ToolActivityInput = Omit<ActivityInput, "outcome" | "failure">;

/** The entry for one call; result is null when the call failed. */
type ToolActivity<K extends McpToolName> = (input: McpInput<K>, result: McpResults[K] | null) => ToolActivityInput;

/**
 * Every tool whose annotation isn't read-only. create_media_upload stores nothing itself: its entry,
 * media_upload, is recorded when the file arrives at the upload link, attributed to this client.
 */
export const TOOL_ACTIVITY: { [K in McpToolName]?: ToolActivity<K> } = {
  post_media: (input, result) => ({
    action: "post_create",
    target: { kind: "post", id: result && "postId" in result ? result.postId : undefined },
    detail: { channelId: input.channelId, mediaId: input.mediaId },
  }),
};
