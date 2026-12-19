// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

import initial from "../../migrations/0001_initial.sql";
import dropStepColumns from "../../migrations/0002_drop_step_columns.sql";
import type { Migration } from "../migrations";

/** Every migration file in migrations/, in order. Add a line here with each new file. */
export const MIGRATIONS: readonly Migration[] = [
  { version: 1, name: "initial", sql: initial },
  { version: 2, name: "drop_step_columns", sql: dropStepColumns },
];
