// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** Posts and their timeline in the database. */
import type { Page, PostDetail, PostSummary } from "../../shared/api";
import type { ChannelId, JsonObject, MediaId, Post, PostError, PostEvent, PostEventType, PostId, PostStatus } from "../../shared/domain";
import type { Env } from "../env";
import { listMediaRows, toMedia } from "../media/media-store";
import type { SqliteDatabase, Statement } from "../storage/sqlite-database";

/** The longest page of posts. */
export const MAX_PAGE_SIZE = 100;
const DEFAULT_PAGE_SIZE = 20;

/** Where a Post is, as stored: pending or running while it uploads. */
export type PostRowStatus = "pending" | "running" | "done" | "failed";

/** A Post as stored, with the columns the API never shows. */
export interface PostRow {
  seq: number;
  id: string;
  channel_id: string;
  connector_id: string;
  media_id: string;
  fields: string;
  status: PostRowStatus;
  attempt_count: number;
  /** 1 while a manual Retry's single attempt runs or after it failed. */
  is_manual_attempt: number;
  video_id: string | null;
  url: string | null;
  error: string | null;
  retry_block: Post["retryBlock"];
  state: string;
  created_at: number;
  updated_at: number;
  published_at: number | null;
  media_deleted_at: number | null;
}

/** A stored row with its Channel's label, as the lists read it. */
type LabelledRow = PostRow & { channel_label: string | null };

const SELECT_LABELLED = "SELECT posts.*, channels.label AS channel_label FROM posts LEFT JOIN channels ON channels.id = posts.channel_id";

/** The API's status for a stored one. */
function toStatus(status: PostRowStatus): PostStatus {
  return status === "pending" || status === "running" ? "uploading" : status;
}

function toPostSummary(row: LabelledRow): PostSummary {
  const fields = JSON.parse(row.fields) as JsonObject;
  return {
    id: row.id as PostId,
    channelId: row.channel_id as ChannelId,
    connectorId: row.connector_id,
    mediaId: row.media_id as MediaId,
    fields,
    status: toStatus(row.status),
    attemptCount: row.attempt_count,
    videoId: row.video_id,
    url: row.url,
    error: row.error ? (JSON.parse(row.error) as PostError) : null,
    retryBlock: row.retry_block,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    publishedAt: row.published_at,
    mediaDeletedAt: row.media_deleted_at,
    channelLabel: row.channel_label,
    title: typeof fields.title === "string" ? fields.title : "",
  };
}

/** Reads one Post row. */
export async function findPostRow(db: SqliteDatabase, id: PostId): Promise<PostRow | null> {
  return db.prepare("SELECT * FROM posts WHERE id = ?").bind(id).first<PostRow>();
}

/** Everything about one Post, or null. Media links are built for `origin`. */
export async function readPostDetail(env: Env, id: PostId, origin: string): Promise<PostDetail | null> {
  const db = env.DB;
  const [posts, events] = await db.batch([
    db.prepare(`${SELECT_LABELLED} WHERE posts.id = ?`).bind(id),
    db.prepare("SELECT type, message, created_at FROM post_events WHERE post_id = ? ORDER BY created_at, id").bind(id),
  ]);
  const row = posts?.results[0] as LabelledRow | undefined;
  if (!row) return null;
  const post = toPostSummary(row);
  const thumbnailId = typeof post.fields.thumbnailMediaId === "string" ? [post.fields.thumbnailMediaId] : [];
  const mediaRows = await listMediaRows(db, [post.mediaId, ...thumbnailId]);
  return {
    post,
    media: await Promise.all(mediaRows.map((m) => toMedia(env, m, origin))),
    events: (events?.results as { type: PostEventType; message: string | null; created_at: number }[]).map((e): PostEvent => ({ type: e.type, message: e.message, createdAt: e.created_at })),
  };
}

/** Which posts to list. */
export interface PostListInput {
  status?: PostStatus;
  channelId?: ChannelId;
  /** Leave out paused Channels' Posts, as the MCP must. */
  isPausedHidden?: boolean;
  cursor?: string;
  limit?: number;
}

/** Posts newest first, a page at a time. The cursor is opaque to callers. */
export async function listPostSummaries(db: SqliteDatabase, query: PostListInput): Promise<Page<PostSummary>> {
  const limit = Math.min(Math.max(1, Math.floor(query.limit ?? DEFAULT_PAGE_SIZE)), MAX_PAGE_SIZE);
  const where: string[] = [];
  const params: (string | number)[] = [];
  const cursorSeq = query.cursor ? Number(query.cursor) : null;
  if (cursorSeq !== null && Number.isFinite(cursorSeq)) (where.push("posts.seq < ?"), params.push(cursorSeq));
  if (query.status === "uploading") where.push("posts.status IN ('pending', 'running')");
  else if (query.status) (where.push("posts.status = ?"), params.push(query.status));
  if (query.channelId) (where.push("posts.channel_id = ?"), params.push(query.channelId));
  if (query.isPausedHidden) where.push("COALESCE(channels.is_paused, 0) = 0");
  const sql = `${SELECT_LABELLED} ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY posts.seq DESC LIMIT ?`;
  const { results } = await db.prepare(sql).bind(...params, limit + 1).all<LabelledRow>();
  const rows = results.slice(0, limit);
  return { items: rows.map(toPostSummary), nextCursor: results.length > limit ? String(rows.at(-1)!.seq) : null };
}

/** Adds a timeline entry, once: a repeat with the same type and time is ignored. */
export function addPostEvent(db: SqliteDatabase, event: { postId: PostId; type: PostEventType; message: string | null; at: number }): Statement {
  return db
    .prepare(
      `INSERT INTO post_events (post_id, type, message, created_at)
       SELECT ?1, ?2, ?3, ?4
       WHERE NOT EXISTS (SELECT 1 FROM post_events WHERE post_id = ?1 AND type = ?2 AND created_at = ?4)`,
    )
    .bind(event.postId, event.type, event.message, event.at);
}

/** Removes a Post and its timeline. */
export async function deletePostRows(db: SqliteDatabase, postId: PostId): Promise<void> {
  await db.batch([db.prepare("DELETE FROM post_events WHERE post_id = ?").bind(postId), db.prepare("DELETE FROM posts WHERE id = ?").bind(postId)]);
}
