// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** /api/posts: post a video to Channels, and list, read, retry and delete Posts, and delete a failed Post's video. The AI posts through post_media. */
import { Hono } from "hono";
import { recordActivity } from "../activity/activity-log";
import type { PostSummary } from "../../shared/api";
import { POST_STATUSES, type ChannelId, type JsonValue, type MediaId, type PostId, type PostStatus } from "../../shared/domain";
import { findChannel } from "../channels/channel-store";
import type { AppEnv } from "../http/app-env";
import { createErrorResponse } from "../http/errors";
import { readJsonObject } from "../http/field-values";
import { deleteFailedPostMedia } from "../media/media-cleanup";
import { deletePost } from "../posts/delete-post";
import { checkPost, createPost, PostRejectedError, type CheckedPost } from "../posts/post-media";
import { listPostSummaries, readPostDetail } from "../posts/post-store";
import { retryPost } from "../scheduler/retry-post";

/** The /api/posts routes */
export const postRoutes = new Hono<AppEnv>();

postRoutes.get("/", async (c) => {
  const query = c.req.query();
  const status = POST_STATUSES.includes(query.status as PostStatus) ? (query.status as PostStatus) : undefined;
  return c.json(await listPostSummaries(c.env.DB, { status, channelId: query.channelId as ChannelId | undefined, cursor: query.cursor, limit: query.limit ? Number(query.limit) : undefined }));
});

/** Whether a value is a plain JSON object. */
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

postRoutes.post("/", async (c) => {
  const body = (await readJsonObject(c.req.raw)) ?? {};
  const { mediaId, channelIds, fieldsByChannel } = body;
  if (typeof mediaId !== "string" || !mediaId) return createErrorResponse("validation", "Choose a video.", "mediaId");
  if (!Array.isArray(channelIds) || channelIds.length === 0 || !channelIds.every((id) => typeof id === "string")) {
    return createErrorResponse("validation", "Choose at least one channel.", "channelIds");
  }
  if (new Set(channelIds).size !== channelIds.length) return createErrorResponse("validation", "Each channel can be chosen once.", "channelIds");
  if (!isObject(fieldsByChannel)) return createErrorResponse("validation", "fieldsByChannel is an object keyed by channel id.", "fieldsByChannel");
  // Every Channel is checked before any Post is made, so one refusal makes none.
  const checked: CheckedPost[] = [];
  for (const channelId of channelIds as ChannelId[]) {
    const fields = fieldsByChannel[channelId] ?? {};
    if (!isObject(fields)) return createErrorResponse("validation", "Fields are an object.", `fieldsByChannel.${channelId}`);
    try {
      checked.push(await checkPost(c.env, { mediaId: mediaId as MediaId, channelId, fields: fields as Record<string, JsonValue>, mayOverrideDefaults: true }));
    } catch (error) {
      if (!(error instanceof PostRejectedError)) throw error;
      const label = (await findChannel(c.env.DB, channelId))?.label;
      if (error.code === "not_found") return createErrorResponse("not_found", `Channel ${label ?? channelId} isn't there or is paused.`, "channelIds");
      const field = error.field?.startsWith("fields.") ? `fieldsByChannel.${channelId}.${error.field.slice("fields.".length)}` : error.field;
      return createErrorResponse(error.code, `${label}: ${error.message}`, field);
    }
  }
  const origin = new URL(c.req.url).origin;
  const posts: PostSummary[] = [];
  for (const one of checked) {
    const { post } = await createPost(c.env, one, origin);
    posts.push(post);
    await recordActivity(c.env.DB, c.get("actor"), { action: "post_create", target: { kind: "post", id: post.id, label: post.title }, detail: { channelId: post.channelId, mediaId: one.mediaId } });
  }
  return c.json({ posts });
});

postRoutes.get("/:postId", async (c) => {
  const detail = await readPostDetail(c.env, c.req.param("postId") as PostId, new URL(c.req.url).origin);
  return detail ? c.json(detail) : createErrorResponse("not_found", "No such post.");
});

postRoutes.post("/:postId/retry", async (c) => {
  try {
    const detail = await retryPost(c.env, c.req.param("postId") as PostId, new URL(c.req.url).origin);
    await recordActivity(c.env.DB, c.get("actor"), { action: "post_retry", target: { kind: "post", id: detail.post.id, label: detail.post.title } });
    return c.json(detail);
  } catch (error) {
    if (error instanceof PostRejectedError) return createErrorResponse(error.code, error.message, error.field);
    throw error;
  }
});

postRoutes.delete("/:postId/media", async (c) => {
  const postId = c.req.param("postId") as PostId;
  const origin = new URL(c.req.url).origin;
  const before = await readPostDetail(c.env, postId, origin);
  if (!before) return createErrorResponse("not_found", "No such post.");
  if (before.post.status !== "failed") return createErrorResponse("conflict", "Only a failed post's video can be deleted; a done post's is deleted already.");
  await deleteFailedPostMedia(c.env, postId, Date.now());
  await recordActivity(c.env.DB, c.get("actor"), { action: "post_media_delete", target: { kind: "post", id: postId, label: before.post.title } });
  return c.json((await readPostDetail(c.env, postId, origin))!);
});

postRoutes.delete("/:postId", async (c) => {
  const postId = c.req.param("postId") as PostId;
  if (!(await deletePost(c.env, postId))) return createErrorResponse("not_found", "No such post.");
  await recordActivity(c.env.DB, c.get("actor"), { action: "post_delete", target: { kind: "post", id: postId } });
  return c.body(null, 204);
});
