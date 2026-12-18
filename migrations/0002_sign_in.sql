-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

-- Dashboard sessions, kept server-side so sign-out and allowlist removal end them at once.
-- id is the SHA-256 of the cookie's token; the token itself is never stored.
CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

-- Single-use OAuth states for sign-in, and later for connecting Accounts.
CREATE TABLE oauth_states (
  state TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  data TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
