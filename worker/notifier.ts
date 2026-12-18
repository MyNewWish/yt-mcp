// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * Where notifications go besides the dashboard (which always stores them). The only implementation
 * planned is Cloudflare Email Service; the interface keeps the scheduler unaware of it.
 */
import type { Notification } from "../shared/domain";

/** Notifications to send together. */
export interface NotificationBatch {
  to: string[];
  /** Everything raised in one 10-minute window, oldest first. */
  items: Notification[];
  /** For links back to posts and accounts. */
  instanceUrl: string;
  /** The text of each Post the items are about, by Post id. */
  postTextById: Record<string, string>;
}

/** Sends Notifications outside the dashboard. */
export interface Notifier {
  /** False when not configured; the scheduler then only stores notifications. */
  readonly isEnabled: boolean;
  /** Throws on failure; the batch stays un-emailed and is retried on the next cron run. */
  send(batch: NotificationBatch): Promise<void>;
}
