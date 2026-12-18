-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

-- Uploaded images and videos. The file lives in R2 at r2_key until deleted_at; the browser-made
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
