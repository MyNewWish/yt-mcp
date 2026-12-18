// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * What each MCP tool does: the same services the dashboard's API uses. A paused Channel is invisible
 * here: never listed, never postable, its Posts never listed.
 */
import { z } from "zod";
import type { FieldKey, JsonObject, MediaId } from "../../shared/domain";
import type { Actor } from "../activity/activity-log";
import { listChannels } from "../channels/channel-store";
import type { AnyConnector } from "../connector";
import { findConnector } from "../connectors/registry";
import type { Env } from "../env";
import { createId } from "../ids";
import { createUploadLink, UPLOAD_LINK_LIFETIME_MS, type UploadGrant } from "../media/media-links";
import type { McpChannel, McpInput, McpResults, McpToolName } from "./tools";

/** A refusal the agent can act on, returned as a tool error rather than a protocol error. */
export class ToolError extends Error {}

/** Who is calling and where yt-mcp is reached. */
export interface ToolContext {
  env: Env;
  origin: string;
  /** Who Activity entries are attributed to: this client. */
  readActor(): Promise<Actor>;
  /** Notes that this call returned an earlier result rather than changing anything, so it records no Activity. */
  markReplayed(): void;
}

/** How long a post_media idempotency key is remembered. */
export const IDEMPOTENCY_KEY_LIFETIME_MS = 86_400_000;

/** Forgets idempotency keys older than a day; run from the cron. */
export async function deleteExpiredIdempotencyKeys(db: D1Database, now: number): Promise<void> {
  await db.prepare("DELETE FROM mcp_idempotency_keys WHERE created_at <= ?").bind(now - IDEMPOTENCY_KEY_LIFETIME_MS).run();
}

/** A Channel's mandatory fields as JSON Schema: the Connector's own rules, and its text limit for the description. */
function describeFields(connector: AnyConnector, mandatory: readonly FieldKey[]): McpChannel["fields"] {
  return Object.fromEntries(
    mandatory.map((key) => {
      if (key === "description") return [key, { type: "string", maxLength: connector.content.maxChars, description: "The video's description." }];
      const schema = connector.options.shape[key];
      return [key, schema ? (z.toJSONSchema(schema, { io: "input" }) as JsonObject) : {}];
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
};
