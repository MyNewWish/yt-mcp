-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

-- yt-mcp's schema. Later changes come in new numbered files; a released file is never edited.

-- Instance-wide settings (time zone, instance URL, the key check), one row per key.
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

-- Single-use OAuth states for connecting through a network's sign-in.
CREATE TABLE oauth_states (
  state TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  data TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

-- The user's developer app for each Connector; values encrypted (they include secrets).
CREATE TABLE connector_apps (
  connector_id TEXT PRIMARY KEY,
  values_encrypted TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

-- One sign-in to a network (a Connection), holding its encrypted login. It reaches one or more Channels.
CREATE TABLE connections (
  id TEXT PRIMARY KEY,
  connector_id TEXT NOT NULL,
  status TEXT NOT NULL,
  reconnect_at INTEGER,
  tokens_encrypted TEXT NOT NULL,
  token_expires_at INTEGER,
  connected_at INTEGER NOT NULL
);

-- Which Channels each Connection reaches.
CREATE TABLE connection_channels (
  connection_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  PRIMARY KEY (connection_id, channel_id)
);
CREATE INDEX connection_channels_channel ON connection_channels (channel_id);

-- Each channel once, however many Connections reach it. Its login is its best Connection's: the most
-- recently connected one that doesn't need reconnecting. field_settings is JSON; NULL means the defaults.
CREATE TABLE channels (
  id TEXT PRIMARY KEY,
  connector_id TEXT NOT NULL,
  platform_user_id TEXT NOT NULL,
  label TEXT NOT NULL,
  username TEXT,
  display_name TEXT,
  avatar_url TEXT,
  meta TEXT NOT NULL,
  is_paused INTEGER NOT NULL DEFAULT 0,
  field_settings TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (connector_id, platform_user_id)
);

-- What the user writes once. seq orders the list; id is what the API shows.
CREATE TABLE posts (
  seq INTEGER PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  text TEXT NOT NULL,
  text_by_connector TEXT NOT NULL,
  options_by_connector TEXT NOT NULL,
  media_ids TEXT NOT NULL,
  status TEXT NOT NULL,
  scheduled_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  published_at INTEGER,
  media_deleted_at INTEGER
);
CREATE INDEX posts_status ON posts (status, seq);

-- One Post going to one Channel. state is what the last Step saved for the next one.
CREATE TABLE deliveries (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  connector_id TEXT NOT NULL,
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
  published_at INTEGER,
  is_manual_attempt INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX deliveries_post ON deliveries (post_id, position);
CREATE INDEX deliveries_channel ON deliveries (channel_id);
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

-- Uploaded videos and images. The file lives in R2 at r2_key until deleted_at; the browser-made
-- thumbnail (thumbnail_key) is kept for the life of the Post.
CREATE TABLE media (
  id TEXT PRIMARY KEY,
  r2_key TEXT NOT NULL,
  filename TEXT NOT NULL,
  type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  duration_ms INTEGER,
  width INTEGER,
  height INTEGER,
  thumbnail_key TEXT,
  post_id TEXT,
  created_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX media_post ON media (post_id);
CREATE INDEX media_unattached ON media (created_at) WHERE post_id IS NULL AND deleted_at IS NULL;

-- Messages to the user, shown in the dashboard.
CREATE TABLE notifications (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL,
  message TEXT NOT NULL,
  suggestion TEXT,
  post_id TEXT,
  delivery_id TEXT,
  channel_id TEXT,
  connection_id TEXT,
  created_at INTEGER NOT NULL,
  read_at INTEGER
);
CREATE INDEX notifications_unread ON notifications (read_at) WHERE read_at IS NULL;

-- What each Channel (and each Connector App) has used, for its Budgets. A post is reserved when its
-- attempt starts and released if the attempt fails; uploads and quota units are recorded as Steps spend them.
CREATE TABLE budget_usage (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  connector_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  delivery_id TEXT,
  action TEXT NOT NULL,
  amount INTEGER NOT NULL,
  used_at INTEGER NOT NULL
);
CREATE INDEX budget_usage_window ON budget_usage (connector_id, channel_id, used_at);

-- Limits read live from a network, read again only once reset_at has passed.
CREATE TABLE network_allowances (
  connector_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  action TEXT NOT NULL,
  limit_count INTEGER NOT NULL,
  remaining_count INTEGER NOT NULL,
  reset_at INTEGER NOT NULL,
  read_at INTEGER NOT NULL,
  PRIMARY KEY (connector_id, channel_id, action)
);

-- MCP create_post idempotency keys, kept a day. post_id is NULL while the first call is still creating the Post.
CREATE TABLE mcp_idempotency_keys (
  key TEXT PRIMARY KEY,
  post_id TEXT,
  created_at INTEGER NOT NULL
);

-- Activity: one row per action the dashboard or an AI client takes. Kept 90 days.
-- client_id and client_name are set only when via = 'mcp'. detail is small JSON, never secrets or Post text.
CREATE TABLE activity (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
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
-- The 90-day deletion.
CREATE INDEX activity_at ON activity (at);
