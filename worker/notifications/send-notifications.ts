// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * Emails stored Notifications in batches, from the cron. A batch waits until its oldest Notification is 10
 * minutes old, so a bad hour becomes a few emails rather than one per failure. A failed send is
 * retried on the next run.
 */
import type { Notification, NotificationId, PostId } from "../../shared/domain";
import type { Env } from "../env";
import type { Notifier } from "../notifier";
import { readSetting } from "../settings";
import { readEmailStatus } from "../api/bootstrap";
import type { NotificationRow } from "./notification-store";

/** How long the first Notification waits for others to join it. */
export const EMAIL_BATCH_WINDOW_MS = 10 * 60_000;
/** Notifications older than this are only shown in the dashboard: email switched on later doesn't replay history. */
const MAX_EMAIL_AGE_MS = 86_400_000;
const MAX_BATCH_SIZE = 50;

function toItem(row: NotificationRow): Notification {
  return {
    id: row.id as NotificationId,
    kind: row.kind,
    message: row.message,
    suggestion: row.suggestion,
    postId: row.post_id as PostId | null,
    deliveryId: null,
    accountId: null,
    createdAt: row.created_at,
    readAt: row.read_at,
    emailedAt: row.emailed_at,
  };
}

/** Sends the waiting Notifications as one email when the oldest has waited the window. */
export async function sendNotificationEmails(env: Env, notifier: Notifier, now: number): Promise<void> {
  if (!notifier.isEnabled) return;
  const { results } = await env.DB.prepare("SELECT * FROM notifications WHERE emailed_at IS NULL AND created_at > ? ORDER BY created_at, seq LIMIT ?")
    .bind(now - MAX_EMAIL_AGE_MS, MAX_BATCH_SIZE)
    .all<NotificationRow>();
  if (results.length === 0 || results[0]!.created_at > now - EMAIL_BATCH_WINDOW_MS) return;
  const postIds = [...new Set(results.map((r) => r.post_id).filter((id): id is string => id !== null))];
  const { results: posts } = postIds.length
    ? await env.DB.prepare(`SELECT id, text FROM posts WHERE id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(postIds)).all<{ id: string; text: string }>()
    : { results: [] };
  try {
    await notifier.send({
      to: readEmailStatus(env).recipients,
      items: results.map(toItem),
      instanceUrl: (await readSetting(env.DB, "instance_url")) ?? "",
      postTextById: Object.fromEntries(posts.map((p) => [p.id, p.text])),
    });
  } catch (error) {
    console.error("Couldn't email notifications; trying again on the next run.", error);
    return;
  }
  await env.DB.prepare("UPDATE notifications SET emailed_at = ? WHERE id IN (SELECT value FROM json_each(?))").bind(now, JSON.stringify(results.map((r) => r.id))).run();
}
