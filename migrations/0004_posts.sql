-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

-- What the user writes once. seq orders the list; id is what the API shows.
CREATE TABLE posts (
  seq INTEGER PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  text TEXT NOT NULL,
  text_by_provider TEXT NOT NULL,
  options_by_provider TEXT NOT NULL,
  media_ids TEXT NOT NULL,
  status TEXT NOT NULL,
  scheduled_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  published_at INTEGER,
  media_deleted_at INTEGER
);
CREATE INDEX posts_status ON posts (status, seq);

-- One Post going to one Account. state is what the last Step saved for the next one.
CREATE TABLE deliveries (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  status TEXT NOT NULL,
  attempt_count INTEGER NOT NULL,
  auto_retry_count INTEGER NOT NULL,
  run_at INTEGER NOT NULL,
  postponed_reason TEXT,
  platform_post_id TEXT,
  url TEXT,
  error TEXT,
  retry_block TEXT,
  state TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  published_at INTEGER
);
CREATE INDEX deliveries_post ON deliveries (post_id, position);
CREATE INDEX deliveries_account ON deliveries (account_id);
CREATE INDEX deliveries_due ON deliveries (status, run_at);

-- A Post's timeline.
CREATE TABLE post_events (
  id INTEGER PRIMARY KEY,
  post_id TEXT NOT NULL,
  delivery_id TEXT,
  type TEXT NOT NULL,
  message TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX post_events_post ON post_events (post_id, id);
