// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * The remote MCP server's tools (Streamable HTTP at /mcp, OAuth-protected).
 *
 * Inputs are Zod schemas, so one definition validates calls and is published to clients as JSON
 * Schema. Post tools embed every installed Connector's options schema, which is why the tools are
 * built from the registry. Results reuse the internal API's shapes (CODING_STANDARDS.md section 4).
 */
import { z } from "zod";
import type { NeedsBrowser, PostDetail, PostSummary, Page, AccountSummary, ConnectorSummary } from "../../shared/api";
import type { BudgetCheck, MediaId, Millis, PostId } from "../../shared/domain";
import { MAX_UPLOAD_BYTES, MEDIA_TYPES, POST_STATUSES } from "../../shared/domain";
import type { AnyConnector } from "../connector";

/** Every tool the MCP server offers. */
export const MCP_TOOL_NAMES = [
  "list_connectors",
  "list_accounts",
  "get_limits",
  "create_media_upload",
  "create_post",
  "update_post",
  "get_post",
  "list_posts",
  "delete_post",
  "retry_delivery",
] as const;
/** A tool name. */
export type McpToolName = (typeof MCP_TOOL_NAMES)[number];

/** MCP tool annotations, spelled as the MCP spec does; hints for clients deciding whether to ask the user first. */
export interface ToolAnnotations {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  /** True when the tool reaches outside this server (posting to a network). */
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

/** Only reads this instance's data. */
const READ_ONLY_TOOL = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } satisfies ToolAnnotations;
/** Changes Posts, which may publish to a network; repeating it with the same input changes nothing more. */
const POST_CHANGE_TOOL = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true } satisfies ToolAnnotations;

const idSchema = z.string().min(1).max(64);

/** ISO 8601 with Z or an offset. A bare local time is ambiguous for an agent, so it is refused. */
const isoTimeSchema = z.iso.datetime({ offset: true }).describe("ISO 8601 with Z or an offset, e.g. 2026-12-20T09:00:00+01:00");

const scheduleSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("draft") }),
  z.object({ kind: z.literal("now") }),
  z.object({ kind: z.literal("at"), at: isoTimeSchema }),
]);

/** Builds the tools for the installed Connectors. */
export function buildMcpTools(connectors: readonly AnyConnector[]) {
  const optionsByConnectorSchema = z
    .strictObject(Object.fromEntries(connectors.map((p) => [p.id, p.options.optional()])))
    .describe("Options per connector id; only for connectors the post targets.");
  const textByConnectorSchema = z
    .strictObject(Object.fromEntries(connectors.map((p) => [p.id, z.string().max(100_000).optional()])))
    .describe("Text to use instead of `text` for one connector.");
  const accountIdsSchema = z.array(idSchema).min(1).max(50).describe("Account ids from list_accounts.");
  const mediaIdsSchema = z.array(idSchema).max(20).describe("Media ids from create_media_upload, after the file was uploaded.");

  return {
    list_connectors: {
      name: "list_connectors",
      title: "List connectors",
      description: "Social networks this instance supports, whether each is set up (setupUrl opens it in the dashboard), and its content limits.",
      input: z.object({}),
      annotations: READ_ONLY_TOOL,
    },
    list_accounts: {
      name: "list_accounts",
      title: "List accounts",
      description: "Connected social accounts. Use their ids in create_post. Connecting an account happens in the dashboard.",
      input: z.object({ connectorId: z.string().optional() }),
      annotations: READ_ONLY_TOOL,
    },
    get_limits: {
      name: "get_limits",
      title: "Get posting limits",
      description: "Whether posts to these accounts at a time fit their limits, how much is left, and the earliest time that fits.",
      input: z.object({
        accountIds: z.array(idSchema).max(50).optional().describe("All accounts when omitted."),
        at: isoTimeSchema.optional().describe("Now when omitted."),
      }),
      annotations: READ_ONLY_TOOL,
    },
    create_media_upload: {
      name: "create_media_upload",
      title: "Create a media upload",
      description: "Returns a one-time URL to PUT an image or video to (valid 1 hour). Pass the returned mediaId to create_post once uploaded.",
      input: z.object({
        filename: z.string().min(1).max(200),
        contentType: z.enum(MEDIA_TYPES),
        sizeBytes: z.number().int().positive().max(MAX_UPLOAD_BYTES),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    create_post: {
      name: "create_post",
      title: "Create a post",
      description: "Save a draft, schedule a post, or publish now to one or more accounts.",
      input: z.object({
        text: z.string().max(100_000),
        textByConnector: textByConnectorSchema.optional(),
        accountIds: accountIdsSchema,
        mediaIds: mediaIdsSchema.optional(),
        optionsByConnector: optionsByConnectorSchema.optional(),
        schedule: scheduleSchema,
        idempotencyKey: z.string().min(1).max(255).optional().describe("Repeat a call with the same key to get the first result instead of a second post."),
      }),
      annotations: POST_CHANGE_TOOL,
    },
    update_post: {
      name: "update_post",
      title: "Update a post",
      description: "Change a draft or scheduled post. Only the fields you send change.",
      input: z.object({
        postId: idSchema,
        text: z.string().max(100_000).optional(),
        textByConnector: textByConnectorSchema.optional(),
        accountIds: accountIdsSchema.optional(),
        mediaIds: mediaIdsSchema.optional(),
        optionsByConnector: optionsByConnectorSchema.optional(),
        schedule: scheduleSchema.optional(),
      }),
      annotations: POST_CHANGE_TOOL,
    },
    get_post: {
      name: "get_post",
      title: "Get a post",
      description: "A post with each delivery's status, live links and its event timeline.",
      input: z.object({ postId: idSchema }),
      annotations: READ_ONLY_TOOL,
    },
    list_posts: {
      name: "list_posts",
      title: "List posts",
      description: "Posts, newest first, with each delivery's status, filtered by status, account, connector or text.",
      input: z.object({
        status: z.enum(POST_STATUSES).optional(),
        accountId: idSchema.optional(),
        connectorId: z.string().optional(),
        search: z.string().max(200).optional(),
        cursor: z.string().optional(),
        limit: z.number().int().min(1).max(100).default(20),
      }),
      annotations: READ_ONLY_TOOL,
    },
    delete_post: {
      name: "delete_post",
      title: "Delete a post",
      description: "Delete a post and cancel its pending deliveries. Already published posts stay on the networks.",
      input: z.object({ postId: idSchema }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    retry_delivery: {
      name: "retry_delivery",
      title: "Retry a failed delivery",
      description: "One more attempt for a failed delivery, or every failed delivery of the post. Same as the dashboard's Retry button.",
      input: z.object({ postId: idSchema, deliveryId: idSchema.optional() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
  } satisfies { [K in McpToolName]: McpTool<z.ZodType> & { name: K } };
}

/** The tools for a set of Connectors. */
export type McpTools = ReturnType<typeof buildMcpTools>;
/** A tool's validated input. */
export type McpInput<K extends McpToolName> = z.output<McpTools[K]["input"]>;

/** What each tool returns. Shapes are the internal API's; tools that need the user in a browser return NeedsBrowser. */
export interface McpResults {
  list_connectors: ConnectorSummary[];
  list_accounts: AccountSummary[];
  get_limits: BudgetCheck[];
  create_media_upload: { mediaId: MediaId; uploadUrl: string; method: "PUT"; headers: Record<string, string>; expiresAt: Millis };
  /** NeedsBrowser when a target Account must be reconnected or its Connector App isn't set up. */
  create_post: PostDetail | NeedsBrowser;
  update_post: PostDetail | NeedsBrowser;
  get_post: PostDetail;
  list_posts: Page<PostSummary>;
  delete_post: { deletedPostId: PostId };
  /** NeedsBrowser when the Account must be reconnected first. */
  retry_delivery: PostDetail | NeedsBrowser;
}
