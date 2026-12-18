// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** /api/posts: list, read, retry and delete Posts, and delete a failed Post's video. Posts are made by the AI, through post_media. */
import { Hono } from "hono";
import { recordActivity } from "../activity/activity-log";
import { POST_STATUSES, type ChannelId, type PostId, type PostStatus } from "../../shared/domain";
import type { AppEnv } from "../http/app-env";
import { createErrorResponse } from "../http/errors";
import { deleteFailedPostMedia } from "../media/media-cleanup";
import { deletePost } from "../posts/delete-post";
import { PostRejectedError } from "../posts/post-media";
import { listPostSummaries, readPostDetail } from "../posts/post-store";
import { retryPost } from "../scheduler/retry-post";

/** The /api/posts routes */
export const postRoutes = new Hono<AppEnv>();

postRoutes.get("/", async (c) => {
  const query = c.req.query();
  const status = POST_STATUSES.includes(query.status as PostStatus) ? (query.status as PostStatus) : undefined;
  return c.json(await listPostSummaries(c.env.DB, { status, channelId: query.channelId as ChannelId | undefined, cursor: query.cursor, limit: query.limit ? Number(query.limit) : undefined }));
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
