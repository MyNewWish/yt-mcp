-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

-- MCP: create_post idempotency keys (kept a day) and when each authorised client was last used.
-- Clients, grants and tokens themselves live in OAUTH_KV, owned by workers-oauth-provider.

-- post_id is NULL while the first call is still creating the Post.
CREATE TABLE mcp_idempotency_keys (
  email TEXT NOT NULL,
  key TEXT NOT NULL,
  post_id TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (email, key)
);

CREATE TABLE mcp_client_usage (
  email TEXT NOT NULL,
  client_id TEXT NOT NULL,
  last_used_at INTEGER NOT NULL,
  PRIMARY KEY (email, client_id)
);
