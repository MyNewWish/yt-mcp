// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "./app-env";
import { createErrorResponse } from "./errors";

/** Methods that only read, which other sites may cause without harm. */
const SAFE_METHODS = ["GET", "HEAD", "OPTIONS"];

/**
 * Refuses state-changing requests whose Origin isn't this instance, so other sites can't act as a
 * signed-in user. Browsers send Origin on every such fetch; a request without one is refused too.
 */
export function requireSameOrigin(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (!SAFE_METHODS.includes(c.req.method) && c.req.header("origin") !== new URL(c.req.url).origin) {
      return createErrorResponse("forbidden", "This request must come from the Fanout dashboard.");
    }
    await next();
  };
}
