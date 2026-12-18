// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** Posts, Deliveries and their timeline in D1. */
import type { Page, PostDetail, PostSummary } from "../../shared/api";
import type { ChannelId, Delivery, DeliveryError, DeliveryId, Post, PostEvent, PostEventType, PostId, PostStatus, ConnectorId } from "../../shared/domain";
import type { Env } from "../env";
import { listMediaRows, toMedia } from "../media/media-store";

/** The longest page of posts. */
export const MAX_PAGE_SIZE = 100;
const DEFAULT_PAGE_SIZE = 20;

interface PostRow {
  seq: number;
  id: string;
  text: string;
  text_by_connector: string;
  options_by_connector: string;
  media_ids: string;
  status: PostStatus;
  scheduled_at: number | null;
  created_at: number;
  updated_at: number;
  published_at: number | null;
  media_deleted_at: number | null;
}

/** A Delivery as stored, with the Step state the API never shows. */
export interface DeliveryRow {
  id: string;
  post_id: string;
  channel_id: string;
  connector_id: string;
  position: number;
  status: Delivery["status"];
  attempt_count: number;
  auto_retry_count: number;
  run_at: number;
  postponed_reason: string | null;
  platform_post_id: string | null;
  url: string | null;
  error: string | null;
  retry_block: Delivery["retryBlock"];
  state: string;
  updated_at: number;
  published_at: number | null;
  /** 1 while a manual Retry's single attempt runs or after it failed. */
  is_manual_attempt: number;
}

interface EventRow {
  delivery_id: string | null;
  type: PostEventType;
  message: string | null;
  created_at: number;
}

/** A Post row as the API shows it. */
export function toPost(row: PostRow): Post {
  return {
    id: row.id as PostId,
    text: row.text,
    textByConnector: JSON.parse(row.text_by_connector) as Post["textByConnector"],
    optionsByConnector: JSON.parse(row.options_by_connector) as Post["optionsByConnector"],
    mediaIds: JSON.parse(row.media_ids) as Post["mediaIds"],
    status: row.status,
    scheduledAt: row.scheduled_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    publishedAt: row.published_at,
    mediaDeletedAt: row.media_deleted_at,
  };
}

function toDelivery(row: DeliveryRow): Delivery {
  return {
    id: row.id as DeliveryId,
    postId: row.post_id as PostId,
    channelId: row.channel_id as ChannelId,
    connectorId: row.connector_id,
    status: row.status,
    attemptCount: row.attempt_count,
    autoRetryCount: row.auto_retry_count,
    runAt: row.run_at,
    postponedReason: row.postponed_reason,
    platformPostId: row.platform_post_id,
    url: row.url,
    error: row.error ? (JSON.parse(row.error) as DeliveryError) : null,
    retryBlock: row.retry_block,
    updatedAt: row.updated_at,
  };
}

/** Reads one Post row. */
export async function findPostRow(db: D1Database, id: PostId): Promise<PostRow | null> {
  return db.prepare("SELECT * FROM posts WHERE id = ?").bind(id).first<PostRow>();
}

/** Reads one Delivery row. */
export async function findDeliveryRow(db: D1Database, id: DeliveryId): Promise<DeliveryRow | null> {
  return db.prepare("SELECT * FROM deliveries WHERE id = ?").bind(id).first<DeliveryRow>();
}

/** Everything about one Post, or null. Media links are built for `origin`. */
export async function readPostDetail(env: Env, id: PostId, origin: string): Promise<PostDetail | null> {
  const db = env.DB;
  const [posts, deliveries, events] = await db.batch([
    db.prepare("SELECT * FROM posts WHERE id = ?").bind(id),
    db.prepare("SELECT * FROM deliveries WHERE post_id = ? ORDER BY position").bind(id),
    db.prepare("SELECT delivery_id, type, message, created_at FROM post_events WHERE post_id = ? ORDER BY created_at, id").bind(id),
  ]);
  const row = posts?.results[0] as PostRow | undefined;
  if (!row) return null;
  const post = toPost(row);
  const mediaRows = await listMediaRows(db, post.mediaIds);
  return {
    post,
    deliveries: (deliveries?.results as DeliveryRow[]).map(toDelivery),
    media: await Promise.all(mediaRows.map((m) => toMedia(env, m, origin))),
    events: (events?.results as EventRow[]).map(
      (e): PostEvent => ({ type: e.type, deliveryId: e.delivery_id as DeliveryId | null, message: e.message, createdAt: e.created_at }),
    ),
  };
}

/** Which posts to list. */
export interface PostListInput {
  status?: PostStatus;
  channelId?: ChannelId;
  connectorId?: ConnectorId;
  search?: string;
  cursor?: string;
  limit?: number;
}

/** Posts newest first, a page at a time. The cursor is opaque to callers. */
export async function listPostSummaries(env: Env, query: PostListInput, origin: string): Promise<Page<PostSummary>> {
  const db = env.DB;
  const limit = Math.min(Math.max(1, Math.floor(query.limit ?? DEFAULT_PAGE_SIZE)), MAX_PAGE_SIZE);
  const where: string[] = [];
  const params: (string | number)[] = [];
  const cursorSeq = query.cursor ? Number(query.cursor) : null;
  if (cursorSeq !== null && Number.isFinite(cursorSeq)) (where.push("seq < ?"), params.push(cursorSeq));
  if (query.status) (where.push("status = ?"), params.push(query.status));
  if (query.channelId) (where.push("id IN (SELECT post_id FROM deliveries WHERE channel_id = ?)"), params.push(query.channelId));
  if (query.connectorId) (where.push("id IN (SELECT post_id FROM deliveries WHERE connector_id = ?)"), params.push(query.connectorId));
  if (query.search) (where.push("text LIKE ? ESCAPE '\\'"), params.push(`%${query.search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`));
  const sql = `SELECT * FROM posts ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY seq DESC LIMIT ?`;
  const { results } = await db.prepare(sql).bind(...params, limit + 1).all<PostRow>();
  const rows = results.slice(0, limit);
  const deliveries = rows.length
    ? (
        await db
          .prepare(`SELECT id, post_id, channel_id, connector_id, status, url FROM deliveries WHERE post_id IN (${rows.map(() => "?").join(", ")}) ORDER BY position`)
          .bind(...rows.map((r) => r.id))
          .all<Pick<DeliveryRow, "id" | "post_id" | "channel_id" | "connector_id" | "status" | "url">>()
      ).results
    : [];
  const mediaRows = await listMediaRows(db, rows.flatMap((r) => toPost(r).mediaIds));
  const thumbnailUrlsByPost = new Map<string, string[]>();
  for (const media of await Promise.all(mediaRows.filter((m) => m.thumbnail_key).map((m) => toMedia(env, m, origin)))) {
    if (media.postId && media.thumbnailUrl) thumbnailUrlsByPost.set(media.postId, [...(thumbnailUrlsByPost.get(media.postId) ?? []), media.thumbnailUrl]);
  }
  return {
    items: rows.map((row) => ({
      ...toPost(row),
      deliveries: deliveries
        .filter((d) => d.post_id === row.id)
        .map((d) => ({ id: d.id as DeliveryId, channelId: d.channel_id as ChannelId, connectorId: d.connector_id, status: d.status, url: d.url })),
      thumbnailUrls: thumbnailUrlsByPost.get(row.id) ?? [],
    })),
    nextCursor: results.length > limit ? String(rows.at(-1)!.seq) : null,
  };
}

/** Adds a timeline entry, once: a repeat with the same Delivery, type and time is ignored. */
export function addPostEvent(db: D1Database, event: { postId: PostId; deliveryId: DeliveryId | null; type: PostEventType; message: string | null; at: number }): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO post_events (post_id, delivery_id, type, message, created_at)
       SELECT ?1, ?2, ?3, ?4, ?5
       WHERE NOT EXISTS (SELECT 1 FROM post_events WHERE post_id = ?1 AND delivery_id IS ?2 AND type = ?3 AND created_at = ?5)`,
    )
    .bind(event.postId, event.deliveryId, event.type, event.message, event.at);
}

/**
 * Brings a Post's status in line with its Deliveries: publishing while any is unfinished, then
 * published, failed or partial. Drafts and scheduled Posts keep their status until a Delivery starts.
 */
export function refreshPostStatus(db: D1Database, postId: PostId, now: number): D1PreparedStatement[] {
  return [
    db
      .prepare(
        `UPDATE posts SET updated_at = ?2, status = CASE
           WHEN EXISTS (SELECT 1 FROM deliveries WHERE post_id = ?1 AND status IN ('pending', 'running', 'postponed'))
             THEN CASE WHEN EXISTS (SELECT 1 FROM deliveries WHERE post_id = ?1 AND status <> 'pending') THEN 'publishing' ELSE status END
           WHEN NOT EXISTS (SELECT 1 FROM deliveries WHERE post_id = ?1 AND status <> 'published') THEN 'published'
           WHEN NOT EXISTS (SELECT 1 FROM deliveries WHERE post_id = ?1 AND status <> 'failed') THEN 'failed'
           ELSE 'partial' END
         WHERE id = ?1`,
      )
      .bind(postId, now),
    db.prepare("UPDATE posts SET published_at = ?2 WHERE id = ?1 AND published_at IS NULL AND status IN ('published', 'partial')").bind(postId, now),
  ];
}

/** Every Delivery of a Post, for cancelling their alarms. */
export async function listDeliveryIds(db: D1Database, postId: PostId): Promise<DeliveryId[]> {
  const { results } = await db.prepare("SELECT id FROM deliveries WHERE post_id = ?").bind(postId).all<{ id: string }>();
  return results.map((r) => r.id as DeliveryId);
}

/** Removes a Post, its Deliveries and its timeline. */
export async function deletePostRows(db: D1Database, postId: PostId): Promise<void> {
  await db.batch([
    db.prepare("DELETE FROM post_events WHERE post_id = ?").bind(postId),
    db.prepare("DELETE FROM deliveries WHERE post_id = ?").bind(postId),
    db.prepare("DELETE FROM posts WHERE id = ?").bind(postId),
  ]);
}
