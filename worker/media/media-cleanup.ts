// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * Deleting stored files so the disk doesn't fill: a video (and its thumbnail image) once every Post
 * using it is done, a failed Post's when the owner asks, and 7 days after its upload when no Post needs it
 * (never posted, or every Post using it done or failed). A video several Posts use stays while any of them still uploads.
 */
import type { PostId, Millis } from "../../shared/domain";
import type { Env } from "../env";
import { addPostEvent } from "../posts/post-store";
import { MEDIA_RETENTION_MS } from "../scheduler";
import type { MediaRow } from "./media-store";

/** Uploads removed per housekeeping run. */
const MAX_UPLOADS_PER_RUN = 200;

/** The media ids a Post points at: its video and, when its fields name one, its thumbnail image. */
const POST_MEDIA_IDS = "SELECT media_id FROM posts WHERE id = ?1 UNION SELECT json_extract(fields, '$.thumbnailMediaId') FROM posts WHERE id = ?1";
/** Media a Post waiting or uploading needs. */
const UNFINISHED_MEDIA_IDS =
  "SELECT media_id FROM posts WHERE status IN ('pending', 'running') UNION SELECT json_extract(fields, '$.thumbnailMediaId') FROM posts WHERE status IN ('pending', 'running') AND json_extract(fields, '$.thumbnailMediaId') IS NOT NULL";
/** Media a Post that isn't done still needs. */
const NEEDED_MEDIA_IDS =
  "SELECT media_id FROM posts WHERE status <> 'done' UNION SELECT json_extract(fields, '$.thumbnailMediaId') FROM posts WHERE status <> 'done' AND json_extract(fields, '$.thumbnailMediaId') IS NOT NULL";

/**
 * Deletes these files from the media folder and marks them deleted, saying so on every Post that used them.
 * The small preview stays, so the dashboard still shows the Post; it goes when the row does.
 */
async function deleteFiles(env: Env, rows: MediaRow[], now: Millis): Promise<void> {
  if (rows.length === 0) return;
  const ids = JSON.stringify(rows.map((m) => m.id));
  await env.MEDIA.delete(rows.map((m) => m.r2_key));
  const db = env.DB;
  const { results: posts } = await db
    .prepare("SELECT id FROM posts WHERE media_deleted_at IS NULL AND (media_id IN (SELECT value FROM json_each(?1)) OR json_extract(fields, '$.thumbnailMediaId') IN (SELECT value FROM json_each(?1)))")
    .bind(ids)
    .all<{ id: string }>();
  await db.batch([
    db.prepare("UPDATE media SET deleted_at = ? WHERE id IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL").bind(now, ids),
    ...posts.flatMap(({ id }) => [
      db.prepare("UPDATE posts SET media_deleted_at = ?, retry_block = CASE WHEN status = 'failed' THEN 'media_deleted' ELSE retry_block END WHERE id = ?").bind(now, id),
      addPostEvent(db, { postId: id as PostId, type: "media_deleted", message: "Video deleted from yt-mcp; the post links to YouTube's copy", at: now }),
    ]),
  ]);
}

/** After a Post is done: deletes its files unless another Post still needs them. Never throws. */
export async function deleteMediaIfDone(env: Env, postId: PostId, now: Millis): Promise<void> {
  try {
    const { results } = await env.DB.prepare(`SELECT * FROM media WHERE id IN (${POST_MEDIA_IDS}) AND deleted_at IS NULL AND id NOT IN (${NEEDED_MEDIA_IDS})`)
      .bind(postId)
      .all<MediaRow>();
    await deleteFiles(env, results, now);
  } catch (error) {
    // The housekeeping sweep tries again.
    console.error(`Couldn't delete the media of post ${postId}:`, error);
  }
}

/** The owner's request for a failed Post: deletes its files unless another Post still uploads them. */
export async function deleteFailedPostMedia(env: Env, postId: PostId, now: Millis): Promise<void> {
  const { results } = await env.DB.prepare(
    `SELECT * FROM media WHERE id IN (${POST_MEDIA_IDS}) AND deleted_at IS NULL
       AND id NOT IN (${UNFINISHED_MEDIA_IDS})`,
  )
    .bind(postId)
    .all<MediaRow>();
  await deleteFiles(env, results, now);
}

/** After a Post was deleted: removes these files entirely, unless a remaining Post points at them. */
export async function deleteUnusedMedia(env: Env, ids: readonly string[]): Promise<void> {
  const { results } = await env.DB.prepare(
    "SELECT * FROM media WHERE id IN (SELECT value FROM json_each(?)) AND id NOT IN (SELECT media_id FROM posts) AND id NOT IN (SELECT json_extract(fields, '$.thumbnailMediaId') FROM posts WHERE json_extract(fields, '$.thumbnailMediaId') IS NOT NULL)",
  )
    .bind(JSON.stringify(ids))
    .all<MediaRow>();
  if (results.length === 0) return;
  await env.MEDIA.delete(results.flatMap((m) => [m.r2_key, ...(m.thumbnail_key ? [m.thumbnail_key] : [])]));
  await env.DB.prepare("DELETE FROM media WHERE id IN (SELECT value FROM json_each(?))")
    .bind(JSON.stringify(results.map((m) => m.id)))
    .run();
}

/**
 * The housekeeping sweep: files of done Posts whose deletion failed, and Media 7 days old that no Post
 * waiting or uploading needs, whatever mix of done and failed Posts used it.
 */
export async function sweepMedia(env: Env, now: Millis): Promise<void> {
  const { results: done } = await env.DB.prepare(
    `SELECT * FROM media WHERE deleted_at IS NULL AND id IN (SELECT media_id FROM posts WHERE status = 'done') AND id NOT IN (${NEEDED_MEDIA_IDS}) LIMIT ?`,
  )
    .bind(MAX_UPLOADS_PER_RUN)
    .all<MediaRow>();
  await deleteFiles(env, done, now);

  // Media only finished Posts use, some failed: the row stays, marked deleted, since those Posts still point at it.
  const { results: finished } = await env.DB.prepare(
    `SELECT * FROM media WHERE deleted_at IS NULL AND created_at < ? AND id IN (SELECT media_id FROM posts UNION SELECT json_extract(fields, '$.thumbnailMediaId') FROM posts) AND id NOT IN (${UNFINISHED_MEDIA_IDS}) LIMIT ?`,
  )
    .bind(now - MEDIA_RETENTION_MS, MAX_UPLOADS_PER_RUN)
    .all<MediaRow>();
  await deleteFiles(env, finished, now);

  const { results: unposted } = await env.DB.prepare(
    `SELECT * FROM media WHERE created_at < ? AND id NOT IN (SELECT media_id FROM posts)
       AND id NOT IN (SELECT json_extract(fields, '$.thumbnailMediaId') FROM posts WHERE json_extract(fields, '$.thumbnailMediaId') IS NOT NULL)
     ORDER BY created_at LIMIT ?`,
  )
    .bind(now - MEDIA_RETENTION_MS, MAX_UPLOADS_PER_RUN)
    .all<MediaRow>();
  await deleteUnusedMedia(env, unposted.map((m) => m.id));
}
