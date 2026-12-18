// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

import { describe, expectTypeOf, it } from "vitest";
import type { McpInput } from "./mcp/tools";
import type { MigrationRunner } from "./migrations";
import { RETRY_POLICY, type RetryPolicy } from "./scheduler";

describe("contracts", () => {
  it("types MCP tool inputs from their schemas", () => {
    expectTypeOf<McpInput<"create_media_upload">["sizeBytes"]>().toEqualTypeOf<number>();
  });

  it("applies migrations and reports what ran", () => {
    expectTypeOf<Awaited<ReturnType<MigrationRunner["apply"]>>>().toHaveProperty("applied");
  });

  it("fixes the agreed retry policy: three automatic retries", () => {
    expectTypeOf(RETRY_POLICY).toExtend<RetryPolicy>();
    expectTypeOf(RETRY_POLICY.autoRetryDelaysMs).toEqualTypeOf<readonly [60_000, 300_000, 1_200_000]>();
  });
});
