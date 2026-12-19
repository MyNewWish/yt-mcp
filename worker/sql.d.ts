// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/** Migration files, loaded as text (module-hooks.ts, vitest.config.ts, scripts/bundle.mjs). */
declare module "*.sql" {
  const sql: string;
  export default sql;
}
