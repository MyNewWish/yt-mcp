// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

import initial from "../../migrations/0001_initial.sql";
import signIn from "../../migrations/0002_sign_in.sql";
import accounts from "../../migrations/0003_accounts.sql";
import posts from "../../migrations/0004_posts.sql";
import media from "../../migrations/0005_media.sql";
import retries from "../../migrations/0006_retries.sql";
import budgets from "../../migrations/0007_budgets.sql";
import mcp from "../../migrations/0008_mcp.sql";
import activity from "../../migrations/0009_activity.sql";
import type { Migration } from "../migrations";

/** Every migration file in migrations/, in order. Add a line here with each new file. */
export const MIGRATIONS: readonly Migration[] = [
  { version: 1, name: "initial", sql: initial },
  { version: 2, name: "sign_in", sql: signIn },
  { version: 3, name: "accounts", sql: accounts },
  { version: 4, name: "posts", sql: posts },
  { version: 5, name: "media", sql: media },
  { version: 6, name: "retries", sql: retries },
  { version: 7, name: "budgets", sql: budgets },
  { version: 8, name: "mcp", sql: mcp },
  { version: 9, name: "activity", sql: activity },
];
