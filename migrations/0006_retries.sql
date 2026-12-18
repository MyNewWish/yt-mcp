-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

-- A manual Retry is one attempt: no automatic retries after it and no notification when it fails.
ALTER TABLE deliveries ADD COLUMN is_manual_attempt INTEGER NOT NULL DEFAULT 0;

-- Messages to the user, always shown in the dashboard; emailed_at is set once an email included it.
CREATE TABLE notifications (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL,
  message TEXT NOT NULL,
  suggestion TEXT,
  post_id TEXT,
  delivery_id TEXT,
  account_id TEXT,
  created_at INTEGER NOT NULL,
  read_at INTEGER,
  emailed_at INTEGER
);
CREATE INDEX notifications_unread ON notifications (read_at) WHERE read_at IS NULL;
CREATE INDEX notifications_unemailed ON notifications (created_at) WHERE emailed_at IS NULL;
