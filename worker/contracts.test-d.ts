// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

import { describe, expectTypeOf, it } from "vitest";
import type { ApiResponse, BudgetCheck, NeedsBrowser, PostDetail } from "../shared";
import type { Env } from "./env";
import type { McpInput, McpResults } from "./mcp/tools";
import type { MigrationRunner } from "./migrations";
import type { Notifier } from "./notifier";
import { RETRY_POLICY, type RetryPolicy } from "./scheduler";

describe("contracts", () => {
  it("types MCP tool inputs from their schemas", () => {
    expectTypeOf<McpInput<"create_post">["schedule"]>().toEqualTypeOf<{ kind: "draft" } | { kind: "now" } | { kind: "at"; at: string }>();
    expectTypeOf<McpInput<"list_posts">["limit"]>().toEqualTypeOf<number>();
  });

  it("gives MCP and the API one shape for a Post", () => {
    expectTypeOf<McpResults["get_post"]>().toEqualTypeOf<ApiResponse<"GET /api/posts/:postId">>();
    expectTypeOf<McpResults["create_post"]>().toEqualTypeOf<PostDetail | NeedsBrowser>();
    expectTypeOf<McpResults["get_limits"]>().toEqualTypeOf<ApiResponse<"POST /api/budgets/check">>();
    expectTypeOf<McpResults["get_limits"]>().toEqualTypeOf<BudgetCheck[]>();
  });

  it("keeps the email binding optional so a deploy without a domain works", () => {
    expectTypeOf<Env["EMAIL"]>().toEqualTypeOf<SendEmail | undefined>();
    expectTypeOf<Env["ALLOWED_EMAILS"]>().toEqualTypeOf<string>();
  });

  it("lets the Notifier report whether it is switched on", () => {
    expectTypeOf<Notifier["isEnabled"]>().toEqualTypeOf<boolean>();
  });

  it("applies migrations and reports what ran", () => {
    expectTypeOf<Awaited<ReturnType<MigrationRunner["apply"]>>>().toHaveProperty("applied");
  });

  it("fixes the agreed retry policy: three automatic retries", () => {
    expectTypeOf(RETRY_POLICY).toExtend<RetryPolicy>();
    expectTypeOf(RETRY_POLICY.autoRetryDelaysMs).toEqualTypeOf<readonly [60_000, 300_000, 1_200_000]>();
  });
});
