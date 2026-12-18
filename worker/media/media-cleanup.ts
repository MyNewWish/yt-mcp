// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * Deleting media so storage stays inside R2's free 10 GB: a Post's files once every Delivery has
 * published, or 30 days after the last attempt when some failed; uploads never attached after 24 hours.
 * Thumbnails stay for the life of the Post; Deliveries keep the networks' links as the record.
 */
import type { PostId, PostStatus } from "../../shared/domain";
import type { Env } from "../env";
import { addPostEvent } from "../posts/post-store";
import { MEDIA_RETENTION_MS } from "../scheduler";
import type { MediaRow } from "./media-store";

/** Posts cleaned per cron run, to stay well inside a Worker invocation's limits. */
const MAX_POSTS_PER_RUN = 20;
/** Stray uploads removed per cron run; R2 deletes up to 1,000 keys in one call. */
const MAX_UPLOADS_PER_RUN = 200;

/** Deletes a Post's files (not thumbnails) and records it; does nothing when there are none left. */
async function deletePostFiles(env: Env, postId: PostId, now: number): Promise<void> {
  const db = env.DB;
  const { results } = await db.prepare("SELECT * FROM media WHERE post_id = ? AND deleted_at IS NULL").bind(postId).all<MediaRow>();
  if (results.length > 0) await env.MEDIA.delete(results.map((m) => m.r2_key));
  await db.batch([
    db.prepare("UPDATE media SET deleted_at = ? WHERE post_id = ? AND deleted_at IS NULL").bind(now, postId),
    db.prepare("UPDATE posts SET media_deleted_at = ? WHERE id = ? AND media_deleted_at IS NULL").bind(now, postId),
    // A failed Delivery can't be retried without its files.
    db.prepare("UPDATE deliveries SET retry_block = 'media_deleted' WHERE post_id = ? AND status = 'failed'").bind(postId),
    addPostEvent(db, { postId, deliveryId: null, type: "media_deleted", message: "Media deleted from yt-mcp; the posts link to the copies on the networks", at: now }),
  ]);
}

/** After a Delivery publishes: deletes the Post's files if every Delivery has now published. Never throws. */
export async function deleteMediaIfPublished(env: Env, postId: PostId, now: number): Promise<void> {
  try {
    const post = await env.DB.prepare("SELECT status FROM posts WHERE id = ? AND media_ids <> '[]' AND media_deleted_at IS NULL").bind(postId).first<{ status: PostStatus }>();
    if (post?.status === "published") await deletePostFiles(env, postId, now);
  } catch (error) {
    // The cron's sweep tries again.
    console.error(`Couldn't delete the media of post ${postId}:`, error);
  }
}

/** Deletes every file and thumbnail of a Post that is being deleted. */
export async function deleteAllPostMedia(env: Env, postId: PostId): Promise<void> {
  const { results } = await env.DB.prepare("SELECT * FROM media WHERE post_id = ?").bind(postId).all<MediaRow>();
  await deleteObjectsAndRows(env, results);
}

async function deleteObjectsAndRows(env: Env, rows: MediaRow[]): Promise<void> {
  if (rows.length === 0) return;
  await env.MEDIA.delete(rows.flatMap((m) => [m.r2_key, ...(m.thumbnail_key ? [m.thumbnail_key] : [])]));
  await env.DB.prepare(`DELETE FROM media WHERE id IN (SELECT value FROM json_each(?))`)
    .bind(JSON.stringify(rows.map((m) => m.id)))
    .run();
}

/** The cron's sweep: published Posts whose deletion failed, expired failed Posts, and stray uploads. */
export async function sweepMedia(env: Env, now: number): Promise<void> {
  const { results: posts } = await env.DB.prepare(
    `SELECT id FROM posts
     WHERE media_ids <> '[]' AND media_deleted_at IS NULL
       AND (status = 'published' OR (status IN ('failed', 'partial') AND updated_at < ?))
     ORDER BY updated_at LIMIT ?`,
  )
    .bind(now - MEDIA_RETENTION_MS.failedPost, MAX_POSTS_PER_RUN)
    .all<{ id: string }>();
  for (const { id } of posts) await deletePostFiles(env, id as PostId, now);

  const { results: strays } = await env.DB.prepare("SELECT * FROM media WHERE post_id IS NULL AND created_at < ? ORDER BY created_at LIMIT ?")
    .bind(now - MEDIA_RETENTION_MS.unattached, MAX_UPLOADS_PER_RUN)
    .all<MediaRow>();
  await deleteObjectsAndRows(env, strays);
}
