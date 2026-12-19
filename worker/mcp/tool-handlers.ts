// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * What each MCP tool does: the same services the dashboard's API uses. A paused Channel is invisible
 * here: never listed, never postable, its Posts never listed.
 */
import { z } from "zod";
import { MAY_BE_EMPTY_KEYS, type ChannelId, type FieldKey, type JsonObject, type JsonValue, type MediaId } from "../../shared/domain";
import type { Actor } from "../activity/activity-log";
import { listChannels } from "../channels/channel-store";
import type { AnyConnector } from "../connector";
import { findConnector } from "../connectors/registry";
import type { Env } from "../env";
import { createId } from "../ids";
import { createUploadLink, UPLOAD_LINK_LIFETIME_MS, type UploadGrant } from "../media/media-links";
import { postMedia, PostRejectedError } from "../posts/post-media";
import { listPostSummaries } from "../posts/post-store";
import type { McpChannel, McpInput, McpResults, McpToolName } from "./tools";

/** A refusal the agent can act on, returned as a tool error rather than a protocol error. */
export class ToolError extends Error {}

/** Who is calling and where yt-mcp is reached. */
export interface ToolContext {
  env: Env;
  origin: string;
  /** Who Activity entries are attributed to: this email through this client. */
  readActor(): Promise<Actor>;
}

/** A Channel's mandatory fields as JSON Schema: the Connector's own rules, and its text limit for the description. */
function describeFields(connector: AnyConnector, mandatory: readonly FieldKey[]): McpChannel["fields"] {
  return Object.fromEntries(
    mandatory.map((key) => {
      if (key === "description") return [key, { type: "string", maxLength: connector.content.maxChars, description: "The video's description." }];
      const schema = connector.options.shape[key];
      const json = schema ? (z.toJSONSchema(schema, { io: "input" }) as JsonObject) : {};
      return [key, MAY_BE_EMPTY_KEYS.includes(key) ? { ...json, type: [json.type ?? "string", "null"] } : json];
    }),
  );
}

/** Every tool's implementation, by name. */
export const TOOL_HANDLERS: { [K in McpToolName]: (ctx: ToolContext, input: McpInput<K>) => Promise<McpResults[K]> } = {
  async list_channels(ctx) {
    // Paused Channels don't exist for the AI.
    const channels = (await listChannels(ctx.env.DB)).filter((channel) => !channel.isPaused);
    return channels.flatMap((channel) => {
      const connector = findConnector(channel.connectorId);
      return connector ? [{ id: channel.id, name: channel.label, fields: describeFields(connector, channel.fieldSettings.mandatory) }] : [];
    });
  },
  async create_media_upload(ctx, input) {
    const actor = await ctx.readActor();
    const grant: UploadGrant = {
      mediaId: createId<MediaId>("med"),
      type: input.contentType,
      sizeBytes: input.sizeBytes,
      filename: input.filename,
      expiresAt: Date.now() + UPLOAD_LINK_LIFETIME_MS,
      email: actor.email ?? "",
      clientId: actor.clientId ?? "",
      clientName: actor.clientName ?? "",
    };
    return {
      mediaId: grant.mediaId,
      uploadUrl: await createUploadLink(ctx.env.ENCRYPTION_KEY, ctx.origin, grant),
      method: "PUT",
      headers: { "content-type": input.contentType, "content-length": String(input.sizeBytes) },
      expiresAt: grant.expiresAt,
    };
  },
  async list_posted_media(ctx, input) {
    return listPostSummaries(ctx.env.DB, { channelId: input.channelId as ChannelId | undefined, limit: input.limit, cursor: input.cursor ?? undefined, isPausedHidden: true });
  },
  async post_media(ctx, input) {
    try {
      const { post } = await postMedia(ctx.env, { mediaId: input.mediaId as MediaId, channelId: input.channelId as ChannelId, fields: input.fields as Record<string, JsonValue> }, ctx.origin);
      return { postId: post.id, status: post.status };
    } catch (error) {
      if (!(error instanceof PostRejectedError)) throw error;
      if (error.code === "needs_reconnect") return { needsBrowser: true, url: `${ctx.origin}/channels`, message: error.message };
      if (error.code === "connector_app_missing") return { needsBrowser: true, url: `${ctx.origin}/connectors`, message: error.message };
      throw new ToolError(error.message);
    }
  },
};
