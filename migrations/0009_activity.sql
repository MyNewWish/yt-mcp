-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

-- Activity: one row per action a signed-in person, or an AI client they approved, takes. Kept 90 days.
-- client_id and client_name are set only when via = 'mcp'. detail is small JSON, never secrets or Post text.
CREATE TABLE activity (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  email TEXT NOT NULL,
  via TEXT NOT NULL,
  client_id TEXT,
  client_name TEXT,
  action TEXT NOT NULL,
  target_kind TEXT,
  target_id TEXT,
  target_label TEXT,
  detail TEXT,
  ip TEXT,
  country TEXT,
  user_agent TEXT,
  outcome TEXT NOT NULL,
  failure TEXT
);

-- Each user's own history, newest first, a page at a time.
CREATE INDEX activity_email_id ON activity (email, id);

-- The cron's 90-day deletion.
CREATE INDEX activity_at ON activity (at);
