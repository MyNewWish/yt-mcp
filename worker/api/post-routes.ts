// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** /api/posts: compose, list, read and delete Posts. */
import { Hono } from "hono";
import { describeScheduleDetail, findRetriedDeliveryIds } from "../activity/activity-detail";
import { recordActivity } from "../activity/activity-log";
import type { PostInput } from "../../shared/api";
import { POST_STATUSES, type AccountId, type DeliveryId, type PostId, type PostStatus } from "../../shared/domain";
import type { AppEnv } from "../http/app-env";
import { createErrorResponse } from "../http/errors";
import { readJsonObject } from "../http/field-values";
import { createPost, duplicatePost, PostRejectedError, updatePost } from "../posts/create-post";
import { deletePost } from "../posts/delete-post";
import { listPostSummaries, readPostDetail } from "../posts/post-store";
import { retryDeliveries } from "../scheduler/retry-deliveries";

/** The /api/posts routes; signed in. */
export const postRoutes = new Hono<AppEnv>();

postRoutes.get("/", async (c) => {
  const query = c.req.query();
  const status = POST_STATUSES.includes(query.status as PostStatus) ? (query.status as PostStatus) : undefined;
  return c.json(
    await listPostSummaries(
      c.env,
      {
      status,
      accountId: query.accountId as AccountId | undefined,
      connectorId: query.connectorId,
      search: query.search?.trim() || undefined,
      cursor: query.cursor,
      limit: query.limit ? Number(query.limit) : undefined,
      },
      new URL(c.req.url).origin,
    ),
  );
});

postRoutes.post("/", async (c) => {
  const body = await readJsonObject(c.req.raw);
  if (!body) return createErrorResponse("validation", "Send the post as a JSON object.");
  try {
    const input = body as unknown as PostInput;
    const detail = await createPost(c.env, input, "web", new URL(c.req.url).origin);
    await recordActivity(c.env.DB, c.get("actor"), {
      action: "post_create",
      target: { kind: "post", id: detail.post.id },
      detail: { ...describeScheduleDetail(input.schedule), accountIds: input.accountIds },
    });
    return c.json(detail);
  } catch (error) {
    if (error instanceof PostRejectedError) return createErrorResponse(error.code, error.message, error.field);
    throw error;
  }
});

postRoutes.get("/:postId", async (c) => {
  const detail = await readPostDetail(c.env, c.req.param("postId") as PostId, new URL(c.req.url).origin);
  return detail ? c.json(detail) : createErrorResponse("not_found", "No such post.");
});

postRoutes.patch("/:postId", async (c) => {
  const body = await readJsonObject(c.req.raw);
  if (!body) return createErrorResponse("validation", "Send the changes as a JSON object.");
  try {
    const patch = body as Partial<PostInput>;
    const detail = await updatePost(c.env, c.req.param("postId") as PostId, patch, new URL(c.req.url).origin);
    await recordActivity(c.env.DB, c.get("actor"), {
      action: "post_update",
      target: { kind: "post", id: detail.post.id },
      // A changed schedule is worth seeing later: who moved this Post's time.
      ...(patch.schedule ? { detail: describeScheduleDetail(patch.schedule) } : {}),
    });
    return c.json(detail);
  } catch (error) {
    if (error instanceof PostRejectedError) return createErrorResponse(error.code, error.message, error.field);
    throw error;
  }
});

postRoutes.post("/:postId/retry", async (c) => {
  const body = await readJsonObject(c.req.raw);
  const deliveryIds = Array.isArray(body?.deliveryIds) ? (body.deliveryIds.filter((id) => typeof id === "string") as DeliveryId[]) : undefined;
  try {
    const detail = await retryDeliveries(c.env, c.req.param("postId") as PostId, deliveryIds, new URL(c.req.url).origin);
    await recordActivity(c.env.DB, c.get("actor"), { action: "post_retry", target: { kind: "post", id: detail.post.id }, detail: { deliveryIds: findRetriedDeliveryIds(detail) } });
    return c.json(detail);
  } catch (error) {
    if (error instanceof PostRejectedError) return createErrorResponse(error.code, error.message, error.field);
    throw error;
  }
});

postRoutes.post("/:postId/duplicate", async (c) => {
  const body = await readJsonObject(c.req.raw);
  try {
    const fromPostId = c.req.param("postId") as PostId;
    const copy = await duplicatePost(c.env, fromPostId, body?.shouldCopyMedia === true, new URL(c.req.url).origin);
    await recordActivity(c.env.DB, c.get("actor"), { action: "post_duplicate", target: { kind: "post", id: copy.post.id }, detail: { fromPostId } });
    return c.json(copy);
  } catch (error) {
    if (error instanceof PostRejectedError) return createErrorResponse(error.code, error.message, error.field);
    throw error;
  }
});

postRoutes.delete("/:postId", async (c) => {
  const postId = c.req.param("postId") as PostId;
  if (!(await deletePost(c.env, postId))) return createErrorResponse("not_found", "No such post.");
  await recordActivity(c.env.DB, c.get("actor"), { action: "post_delete", target: { kind: "post", id: postId } });
  return c.body(null, 204);
});
