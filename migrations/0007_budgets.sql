-- SPDX-License-Identifier: AGPL-3.0-only
-- Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

-- What each Account (and each Provider App) has used, for its Budgets. A post is reserved when its
-- attempt starts and released if the attempt fails; uploads and quota units are recorded as Steps spend them.
CREATE TABLE budget_usage (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  provider_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  delivery_id TEXT,
  action TEXT NOT NULL,
  amount INTEGER NOT NULL,
  used_at INTEGER NOT NULL
);
CREATE INDEX budget_usage_window ON budget_usage (provider_id, account_id, used_at);

-- Limits read live from a network (Instagram, Threads), read again only once reset_at has passed.
CREATE TABLE network_allowances (
  provider_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  action TEXT NOT NULL,
  limit_count INTEGER NOT NULL,
  remaining_count INTEGER NOT NULL,
  reset_at INTEGER NOT NULL,
  read_at INTEGER NOT NULL,
  PRIMARY KEY (provider_id, account_id, action)
);
