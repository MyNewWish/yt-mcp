// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

import { describe, expect, it } from "vitest";
import { z } from "zod";
import { buildMcpTools, MCP_TOOL_NAMES } from "./tools";
import { echoProvider } from "../testing/echo-provider";

const tools = buildMcpTools([echoProvider]);
const accountId = "acc_1";

describe("MCP tools", () => {
  it("offers exactly the agreed tools", () => {
    expect([...MCP_TOOL_NAMES].sort()).toEqual(
      ["create_media_upload", "create_post", "delete_post", "get_limits", "get_post", "list_accounts", "list_posts", "list_providers", "retry_delivery", "update_post"].sort(),
    );
    expect(Object.keys(tools).sort()).toEqual([...MCP_TOOL_NAMES].sort());
  });

  it("accepts a scheduled post with an ISO time and Provider options, applying the Provider's defaults", () => {
    const input = tools.create_post.input.parse({
      text: "Hello",
      accountIds: [accountId],
      schedule: { kind: "at", at: "2026-12-20T09:00:00+01:00" },
      optionsByProvider: { echo: { audience: "followers" } },
    });
    expect(input.optionsByProvider?.echo).toEqual({ audience: "followers", tags: [] });
    expect(input.schedule).toEqual({ kind: "at", at: "2026-12-20T09:00:00+01:00" });
  });

  it("requires options the network makes the user choose", () => {
    const result = tools.create_post.input.safeParse({ text: "x", accountIds: [accountId], schedule: { kind: "now" }, optionsByProvider: { echo: {} } });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(["optionsByProvider", "echo", "audience"]);
  });

  it("rejects options for a Provider that isn't installed, and invalid Provider options", () => {
    expect(tools.create_post.input.safeParse({ text: "x", accountIds: [accountId], schedule: { kind: "now" }, optionsByProvider: { nope: {} } }).success).toBe(false);
    expect(
      tools.create_post.input.safeParse({ text: "x", accountIds: [accountId], schedule: { kind: "now" }, optionsByProvider: { echo: { audience: "everyone" } } }).success,
    ).toBe(false);
  });

  it("rejects a post with no accounts, and a time without a time zone offset", () => {
    expect(tools.create_post.input.safeParse({ text: "x", accountIds: [], schedule: { kind: "now" } }).success).toBe(false);
    expect(tools.create_post.input.safeParse({ text: "x", accountIds: [accountId], schedule: { kind: "at", at: "2026-12-20T09:00:00" } }).success).toBe(false);
  });

  it("only accepts the safe media types and sizes for uploads", () => {
    expect(tools.create_media_upload.input.safeParse({ filename: "a.png", contentType: "image/png", sizeBytes: 10 }).success).toBe(true);
    expect(tools.create_media_upload.input.safeParse({ filename: "a.svg", contentType: "image/svg+xml", sizeBytes: 10 }).success).toBe(false);
    expect(tools.create_media_upload.input.safeParse({ filename: "a.mp4", contentType: "video/mp4", sizeBytes: 101 * 1024 * 1024 }).success).toBe(false);
  });

  it("filters posts only by known statuses", () => {
    expect(tools.list_posts.input.parse({ status: "failed" })).toEqual({ status: "failed", limit: 20 });
    expect(tools.list_posts.input.safeParse({ status: "lost" }).success).toBe(false);
  });

  it("checks limits for a future time", () => {
    expect(tools.get_limits.input.parse({ accountIds: [accountId], at: "2026-12-20T09:00:00Z" })).toEqual({ accountIds: [accountId], at: "2026-12-20T09:00:00Z" });
  });

  it("publishes JSON Schema an MCP client can read, including each Provider's options", () => {
    const schema = z.toJSONSchema(tools.create_post.input, { io: "input" }) as unknown as { properties: { optionsByProvider: { properties: Record<string, unknown> } } };
    expect(Object.keys(schema.properties.optionsByProvider.properties)).toEqual(["echo"]);
    expect(schema.properties.optionsByProvider.properties.echo).toMatchObject({
      type: "object",
      properties: { audience: { enum: ["public", "followers"], title: "Who can see it" } },
      required: ["audience"],
    });
  });

  it("marks which tools only read and which destroy", () => {
    expect(tools.list_posts.annotations).toMatchObject({ readOnlyHint: true });
    expect(tools.delete_post.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(tools.create_post.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
  });
});
