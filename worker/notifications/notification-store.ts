// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** Notifications in D1: raising them, listing them, and marking them read. */
import type { Page } from "../../shared/api";
import type { AccountId, DeliveryId, Notification, NotificationId, NotificationKind, PostId } from "../../shared/domain";
import { createId } from "../ids";

/** A notifications row as stored. */
export interface NotificationRow {
  seq: number;
  id: string;
  kind: NotificationKind;
  message: string;
  suggestion: string | null;
  post_id: string | null;
  delivery_id: string | null;
  account_id: string | null;
  created_at: number;
  read_at: number | null;
  emailed_at: number | null;
}

/** What to tell the user. */
export interface NotificationInput {
  kind: NotificationKind;
  message: string;
  suggestion: string | null;
  postId: PostId | null;
  deliveryId: DeliveryId | null;
  accountId: AccountId | null;
  at: number;
}

const PAGE_SIZE = 50;

/**
 * A statement that raises a Notification, for a batch. Raising the same one twice (a replayed Step)
 * adds nothing: same kind, Delivery, Account and time.
 */
export function raiseNotification(db: D1Database, input: NotificationInput): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO notifications (id, kind, message, suggestion, post_id, delivery_id, account_id, created_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8
       WHERE NOT EXISTS (SELECT 1 FROM notifications WHERE kind = ?2 AND delivery_id IS ?6 AND account_id IS ?7 AND created_at = ?8)`,
    )
    .bind(createId<NotificationId>("ntf"), input.kind, input.message, input.suggestion, input.postId, input.deliveryId, input.accountId, input.at);
}

function toNotification(row: NotificationRow): Notification {
  return {
    id: row.id as NotificationId,
    kind: row.kind,
    message: row.message,
    suggestion: row.suggestion,
    postId: row.post_id as PostId | null,
    deliveryId: row.delivery_id as DeliveryId | null,
    accountId: row.account_id as AccountId | null,
    createdAt: row.created_at,
    readAt: row.read_at,
    emailedAt: row.emailed_at,
  };
}

/** Newest first, a page at a time; the cursor is opaque to callers. */
export async function listNotifications(db: D1Database, cursor: string | undefined): Promise<Page<Notification>> {
  const beforeSeq = cursor ? Number(cursor) : Number.MAX_SAFE_INTEGER;
  const { results } = await db
    .prepare("SELECT * FROM notifications WHERE seq < ? ORDER BY seq DESC LIMIT ?")
    .bind(Number.isFinite(beforeSeq) ? beforeSeq : Number.MAX_SAFE_INTEGER, PAGE_SIZE + 1)
    .all<NotificationRow>();
  const rows = results.slice(0, PAGE_SIZE);
  return { items: rows.map(toNotification), nextCursor: results.length > PAGE_SIZE ? String(rows.at(-1)!.seq) : null };
}

/** How many the user hasn't read. */
export async function countUnreadNotifications(db: D1Database): Promise<number> {
  return (await db.prepare("SELECT COUNT(*) AS count FROM notifications WHERE read_at IS NULL").first<{ count: number }>())?.count ?? 0;
}

/** Marks some, or all, as read. */
export async function markNotificationsRead(db: D1Database, ids: readonly string[] | "all", now: number): Promise<void> {
  if (ids === "all") {
    await db.prepare("UPDATE notifications SET read_at = ? WHERE read_at IS NULL").bind(now).run();
    return;
  }
  await db.prepare("UPDATE notifications SET read_at = ? WHERE read_at IS NULL AND id IN (SELECT value FROM json_each(?))").bind(now, JSON.stringify(ids)).run();
}
