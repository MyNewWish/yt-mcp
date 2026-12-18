// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

import type { Actor } from "../activity/activity-log";
import type { Env } from "../env";

/** Hono's types for this Worker: the bindings, and what middleware puts on the context. */
export interface AppEnv {
  Bindings: Env;
  Variables: {
    /** The signed-in user's email; set by requireSession. */
    email: string;
    /** Who is acting and from where, for Activity entries; set by attachActor. */
    actor: Actor;
  };
}
