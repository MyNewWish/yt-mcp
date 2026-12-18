// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** Migration files, bundled as text by wrangler's Text rule. */
declare module "*.sql" {
  const sql: string;
  export default sql;
}
