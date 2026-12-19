// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * Posting an uploaded video to a Channel: the fields are checked against the Channel's Field settings
 * (exactly its mandatory fields, each by the Connector's own rules), the rest come from its defaults,
 * and the Post joins the upload queue.
 */
import type { ApiErrorCode, PostDetail } from "../../shared/api";
import { findMediaProblems } from "../../shared/check-media";
import { FIELD_KEYS, MAY_BE_EMPTY_KEYS, type Channel, type ChannelId, type ConnectorId, type FieldKey, type JsonObject, type JsonValue, type MediaId, type PostId } from "../../shared/domain";
import { findChannel } from "../channels/channel-store";
import { readConnectorApp } from "../channels/connector-app-store";
import { checkFieldValue } from "../channels/field-settings";
import { findConnector } from "../connectors/registry";
import type { Env } from "../env";
import { createId } from "../ids";
import { listMediaRows, toMediaFacts } from "../media/media-store";
import { addPostEvent, readPostDetail } from "./post-store";

/** Why a Post was refused, in the API's terms. */
export class PostRejectedError extends Error {
  constructor(
    readonly code: Extract<ApiErrorCode, "validation" | "needs_reconnect" | "connector_app_missing" | "conflict" | "not_found" | "media_deleted">,
    message: string,
    readonly field?: string,
  ) {
    super(message);
  }
}

/** What post_media is given. */
export interface PostMediaInput {
  mediaId: MediaId;
  channelId: ChannelId;
  fields: Record<string, JsonValue>;
  /**
   * The dashboard's posting page: any of the Connector's fields may be sent, over the Channel's
   * defaults, and an empty one keeps its default. The AI (post_media) sends exactly the mandatory ones.
   */
  mayOverrideDefaults?: boolean;
}

/** An empty value: the field was left blank, so the Channel's default applies. */
function isEmpty(value: JsonValue | undefined): boolean {
  return value === undefined || value === null || value === "" || (Array.isArray(value) && value.length === 0);
}

/** The same answer for an unknown Channel and a paused one: a paused Channel doesn't exist for the AI. */
const CHANNEL_NOT_FOUND = "Channel not found. Use list_channels for the channels you may post to.";

/** A Post that passed every check, ready to store: what createPost needs. */
export interface CheckedPost {
  channel: Channel;
  connectorId: ConnectorId;
  mediaId: MediaId;
  fields: JsonObject;
}

/** Checks and stores a Post, and starts its upload. Throws PostRejectedError. */
export async function postMedia(env: Env, input: PostMediaInput, origin: string): Promise<PostDetail> {
  return createPost(env, await checkPost(env, input), origin);
}

/** Checks a Post without storing anything, so several can be checked before any is made. Throws PostRejectedError. */
export async function checkPost(env: Env, input: PostMediaInput): Promise<CheckedPost> {
  const channel = await findChannel(env.DB, input.channelId);
  const connector = channel ? findConnector(channel.connectorId) : null;
  if (!channel || !connector || channel.isPaused) throw new PostRejectedError("not_found", CHANNEL_NOT_FOUND, "channelId");

  const { mandatory, defaults } = channel.fieldSettings;
  const sent = input.mayOverrideDefaults
    ? Object.fromEntries(Object.entries(input.fields).filter(([key, value]) => (mandatory as string[]).includes(key) || !isEmpty(value)))
    : { ...input.fields };
  // A field that may be empty and is empty is simply not set (an empty release time posts at once).
  for (const key of MAY_BE_EMPTY_KEYS) if (key in sent && isEmpty(sent[key])) delete sent[key];
  const given = Object.keys(sent);
  const missing = mandatory.filter((key) => !MAY_BE_EMPTY_KEYS.includes(key) && isEmpty(sent[key]));
  const allowed: readonly string[] = input.mayOverrideDefaults ? FIELD_KEYS : mandatory;
  const extra = given.filter((key) => !allowed.includes(key));
  if (missing.length > 0 || extra.length > 0) {
    const parts = [missing.length ? `missing ${missing.join(", ")}` : "", extra.length ? `not asked for ${extra.join(", ")}` : ""].filter(Boolean);
    throw new PostRejectedError("validation", `Send exactly this channel's fields (${mandatory.join(", ")}): ${parts.join("; ")}.`, `fields.${(missing[0] ?? extra[0])!}`);
  }
  for (const key of given) {
    const problem = checkFieldValue(connector, key as FieldKey, sent[key]!);
    if (problem) throw new PostRejectedError("validation", `${key}: ${problem}`, `fields.${key}`);
  }
  // The Channel's defaults, then the fields sent; the options schema fills what YouTube needs and trims the title.
  const merged: Record<string, JsonValue> = { ...defaults, ...sent };
  const { description, ...options } = merged;
  const parsed = connector.options.safeParse(options);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new PostRejectedError("validation", issue?.message ?? "These fields aren't valid.", `fields.${String(issue?.path[0] ?? "")}`);
  }
  const fields: JsonObject = { ...(parsed.data as JsonObject), ...(typeof description === "string" && description ? { description } : {}) };

  const [video] = await listMediaRows(env.DB, [input.mediaId]);
  if (!video) throw new PostRejectedError("validation", "No such media. Upload the video with create_media_upload first, and PUT it before posting.", "mediaId");
  if (video.deleted_at !== null) throw new PostRejectedError("media_deleted", `${video.filename} was deleted from yt-mcp. Upload it again.`, "mediaId");
  const mediaProblem = findMediaProblems(connector.name, connector.content, [toMediaFacts(video)])[0];
  if (mediaProblem) throw new PostRejectedError("validation", mediaProblem, "mediaId");
  if (typeof fields.thumbnailMediaId === "string") {
    const [thumbnail] = await listMediaRows(env.DB, [fields.thumbnailMediaId]);
    if (!thumbnail || thumbnail.deleted_at !== null || !thumbnail.type.startsWith("image/")) {
      throw new PostRejectedError("validation", "thumbnailMediaId must be an uploaded JPEG or PNG image.", "fields.thumbnailMediaId");
    }
  }
  if (connector.appFields.length > 0 && !(await readConnectorApp(env, connector.id))) {
    throw new PostRejectedError("connector_app_missing", `Set up the ${connector.name} app in the dashboard first.`);
  }
  if (channel.status === "needs_reconnect") throw new PostRejectedError("needs_reconnect", `Reconnect ${channel.label} in the dashboard before posting to it.`);
  return { channel, connectorId: connector.id, mediaId: input.mediaId, fields };
}

/** Stores a checked Post and queues its upload. */
export async function createPost(env: Env, { channel, connectorId, mediaId, fields }: CheckedPost, origin: string): Promise<PostDetail> {
  const postId = createId<PostId>("post");
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO posts (id, channel_id, connector_id, media_id, fields, status, attempt_count, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'pending', 0, ?, ?)`,
    ).bind(postId, channel.id, connectorId, mediaId, JSON.stringify(fields), now, now),
    addPostEvent(env.DB, { postId, type: "created", message: `Uploading to ${channel.label}`, at: now }),
  ]);
  env.UPLOADS.add(postId);
  return (await readPostDetail(env, postId, origin))!;
}

