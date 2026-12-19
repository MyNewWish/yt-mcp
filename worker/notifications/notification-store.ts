// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** Notifications in the database: raising them, listing them, and marking them read. */
import type { Page } from "../../shared/api";
import type { ChannelId, Notification, NotificationId, NotificationKind, PostId } from "../../shared/domain";
import { createId } from "../ids";
import type { SqliteDatabase, Statement } from "../storage/sqlite-database";

/** A notifications row as stored. */
export interface NotificationRow {
  seq: number;
  id: string;
  kind: NotificationKind;
  message: string;
  suggestion: string | null;
  post_id: string | null;
  channel_id: string | null;
  created_at: number;
  read_at: number | null;
}

/** What to tell the user. */
export interface NotificationInput {
  kind: NotificationKind;
  message: string;
  suggestion: string | null;
  postId: PostId | null;
  channelId: ChannelId | null;
  at: number;
}

const PAGE_SIZE = 50;

/**
 * A statement that raises a Notification, for a batch. Raising the same one twice (a replayed outcome)
 * adds nothing: same kind, Post, Channel and time.
 */
export function raiseNotification(db: SqliteDatabase, input: NotificationInput): Statement {
  return db
    .prepare(
      `INSERT INTO notifications (id, kind, message, suggestion, post_id, channel_id, created_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7
       WHERE NOT EXISTS (SELECT 1 FROM notifications WHERE kind = ?2 AND post_id IS ?5 AND channel_id IS ?6 AND created_at = ?7)`,
    )
    .bind(createId<NotificationId>("ntf"), input.kind, input.message, input.suggestion, input.postId, input.channelId, input.at);
}

function toNotification(row: NotificationRow): Notification {
  return {
    id: row.id as NotificationId,
    kind: row.kind,
    message: row.message,
    suggestion: row.suggestion,
    postId: row.post_id as PostId | null,
    channelId: row.channel_id as ChannelId | null,
    createdAt: row.created_at,
    readAt: row.read_at,
  };
}

/** Newest first, a page at a time; the cursor is opaque to callers. */
export async function listNotifications(db: SqliteDatabase, cursor: string | undefined): Promise<Page<Notification>> {
  const beforeSeq = cursor ? Number(cursor) : Number.MAX_SAFE_INTEGER;
  const { results } = await db
    .prepare("SELECT * FROM notifications WHERE seq < ? ORDER BY seq DESC LIMIT ?")
    .bind(Number.isFinite(beforeSeq) ? beforeSeq : Number.MAX_SAFE_INTEGER, PAGE_SIZE + 1)
    .all<NotificationRow>();
  const rows = results.slice(0, PAGE_SIZE);
  return { items: rows.map(toNotification), nextCursor: results.length > PAGE_SIZE ? String(rows.at(-1)!.seq) : null };
}

/** How many the user hasn't read. */
export async function countUnreadNotifications(db: SqliteDatabase): Promise<number> {
  return (await db.prepare("SELECT COUNT(*) AS count FROM notifications WHERE read_at IS NULL").first<{ count: number }>())?.count ?? 0;
}

/** Marks some, or all, as read. */
export async function markNotificationsRead(db: SqliteDatabase, ids: readonly string[] | "all", now: number): Promise<void> {
  if (ids === "all") {
    await db.prepare("UPDATE notifications SET read_at = ? WHERE read_at IS NULL").bind(now).run();
    return;
  }
  await db.prepare("UPDATE notifications SET read_at = ? WHERE read_at IS NULL AND id IN (SELECT value FROM json_each(?))").bind(now, JSON.stringify(ids)).run();
}
