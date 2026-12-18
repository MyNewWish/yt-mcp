// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * The MCP server's tools (Streamable HTTP at /mcp, behind MCP_KEY).
 *
 * Inputs are Zod schemas, so one definition validates calls and is published to clients as JSON
 * Schema. A Channel's fields depend on its Field settings, so list_channels describes them per Channel.
 */
import { z } from "zod";
import type { NeedsBrowser, Page, PostSummary } from "../../shared/api";
import type { ChannelId, FieldKey, JsonObject, MediaId, Millis, PostId, PostStatus } from "../../shared/domain";
import { MAX_UPLOAD_BYTES, MEDIA_TYPES } from "../../shared/domain";

/** Every tool the MCP server offers. */
export const MCP_TOOL_NAMES = ["list_channels", "create_media_upload", "post_media", "list_posted_media"] as const;
/** A tool name. */
export type McpToolName = (typeof MCP_TOOL_NAMES)[number];

/** MCP tool annotations, spelled as the MCP spec does; hints for clients deciding whether to ask the user first. */
export interface ToolAnnotations {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  /** True when the tool reaches outside this server (posting to YouTube). */
  openWorldHint: boolean;
}

/** One MCP tool definition. */
export interface McpTool<Input extends z.ZodType> {
  name: McpToolName;
  title: string;
  description: string;
  input: Input;
  annotations: ToolAnnotations;
}

const idSchema = z.string().min(1).max(64);

/** Only reads this instance's data. */
const READ_ONLY_TOOL = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } satisfies ToolAnnotations;

/** Builds the tools. */
export function buildMcpTools() {
  return {
    list_channels: {
      name: "list_channels",
      title: "List channels",
      description:
        "The YouTube channels you may post to, each with the fields post_media needs for it (JSON Schema, with limits). Send exactly those fields; the channel's owner set the rest.",
      input: z.object({}),
      annotations: READ_ONLY_TOOL,
    },
    create_media_upload: {
      name: "create_media_upload",
      title: "Create a media upload",
      description:
        "Returns a one-time URL to PUT a video (or a thumbnail image) to, valid 1 hour, with the headers to send. Once the PUT succeeds, pass mediaId to post_media; one upload can be posted to several channels.",
      input: z.object({
        filename: z.string().min(1).max(200),
        contentType: z.enum(MEDIA_TYPES),
        sizeBytes: z.number().int().positive().max(MAX_UPLOAD_BYTES),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    post_media: {
      name: "post_media",
      title: "Post a video to a channel",
      description:
        "Uploads an uploaded video (mediaId from create_media_upload) to one YouTube channel right away, and returns at once with the post's id and status uploading; list_posted_media shows how it goes. " +
        "fields must hold exactly the fields list_channels gives for that channel; the channel's owner set the rest. Post the same mediaId again to upload it to another channel, before the first post is done: the file is deleted once every post using it is done.",
      input: z.object({
        mediaId: idSchema,
        channelId: idSchema,
        fields: z.record(z.string(), z.json()).describe("Exactly the channel's fields from list_channels, e.g. { \"title\": \"Rye day\" }."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    list_posted_media: {
      name: "list_posted_media",
      title: "List posted videos",
      description:
        "Lists the videos posted with post_media, newest first: channel, title, status (uploading, done or failed), YouTube video id and link once done, and the error when failed. " +
        "Pass nextCursor back as cursor for the next page. A failed post is retried from the yt-mcp dashboard.",
      input: z.object({
        channelId: idSchema.optional().describe("Only this channel's posts."),
        limit: z.number().int().min(1).max(100).optional().describe("Posts per page; 20 by default."),
        cursor: z.string().max(32).nullish().describe("nextCursor from the previous page."),
      }),
      annotations: READ_ONLY_TOOL,
    },
  } satisfies { [K in McpToolName]: McpTool<z.ZodType> & { name: K } };
}

/** The tools. */
export type McpTools = ReturnType<typeof buildMcpTools>;
/** A tool's validated input. */
export type McpInput<K extends McpToolName> = z.output<McpTools[K]["input"]>;

/** A Channel as the AI sees it. */
export interface McpChannel {
  id: ChannelId;
  name: string;
  /** Each field post_media needs for this Channel, as JSON Schema with its limits. */
  fields: Partial<Record<FieldKey, JsonObject>>;
}

/** What each tool returns. */
export interface McpResults {
  list_channels: McpChannel[];
  create_media_upload: { mediaId: MediaId; uploadUrl: string; method: "PUT"; headers: Record<string, string>; expiresAt: Millis };
  /** NeedsBrowser when the channel must be reconnected or its Connector App isn't set up. */
  post_media: { postId: PostId; status: PostStatus } | NeedsBrowser;
  list_posted_media: Page<PostSummary>;
}
