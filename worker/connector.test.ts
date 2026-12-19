// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// The example Connector driven through the Connector interface, with the network faked.
import { describe, expect, it } from "vitest";
import type { ChannelId, ChannelRecord, ConnectionId, JsonObject, MediaId } from "../shared";
import { DEFAULT_FIELD_SETTINGS } from "../shared";
import { ConnectorError, toOptionsJsonSchema, type ConnectorContext, type MediaHandle, type Published } from "./connector";
import { echoConnector } from "./testing/echo-connector";

const channel: ChannelRecord = {
  id: "ch_1" as ChannelId,
  connectionId: "con_1" as ConnectionId,
  isPaused: false,
  fieldSettings: DEFAULT_FIELD_SETTINGS,
  connectorId: "echo",
  platformUserId: "u1",
  label: "Main",
  username: "ana",
  displayName: "Ana",
  avatarUrl: null,
  status: "active",
  reconnectAt: null,
  createdAt: 0,
  tokens: { accessToken: "tok", refreshToken: "ref", expiresAt: null, refreshExpiresAt: null, secret: null },
  meta: {},
};

/** A fake network: answers by "METHOD path", and records what was called. */
function fakeNetwork(routes: Record<string, () => Response>) {
  const calls: string[] = [];
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const key = `${init?.method ?? "GET"} ${new URL(String(input)).pathname}`;
    calls.push(key);
    const route = routes[key];
    if (!route) throw new Error(`Unexpected call: ${key}`);
    return route();
  };
  const ctx: ConnectorContext = { app: { clientId: "c", clientSecret: "s" }, channel, fetch };
  return { ctx, calls };
}

const image: MediaHandle = {
  id: "m1" as MediaId,
  type: "image/png",
  kind: "image",
  sizeBytes: 3,
  filename: "a.png",
  durationMs: null,
  width: 1,
  height: 1,
  url: "https://instance.example/m/m1",
  open: async () => new Response(new Uint8Array([1, 2, 3])).body!,
};

function publish(ctx: ConnectorContext, media: MediaHandle[]): Promise<Published> {
  return echoConnector.publish(ctx, { text: "Hello", media, options: { audience: "public", tags: [] } });
}

describe("a Connector publishing through the interface", () => {
  it("publishes a text post in one call", async () => {
    const { ctx } = fakeNetwork({ "POST /posts": () => Response.json({ id: "p1" }) });
    expect(await publish(ctx, [])).toEqual({ platformPostId: "p1", url: "https://echo.example/p/p1", spent: { post: 1, quota_unit: 0 }, finish: null });
  });

  it("uploads its media before the post, reporting what it spent", async () => {
    const { ctx, calls } = fakeNetwork({
      "POST /media": () => Response.json({ media_id: "x1" }),
      "POST /posts": () => Response.json({ id: "p2" }),
    });
    const result = await publish(ctx, [image, image]);
    expect(calls).toEqual(["POST /media", "POST /media", "POST /posts"]);
    expect(result.spent).toEqual({ post: 1, quota_unit: 20 });
  });

  it("throws a ConnectorError with the network's Retry-After when it is rate limited", async () => {
    const { ctx } = fakeNetwork({ "POST /posts": () => new Response(null, { status: 429, headers: { "retry-after": "30" } }) });
    await expect(publish(ctx, [])).rejects.toMatchObject({ message: "Echo rate limit", isRetryable: true, needsReconnect: false, retryAfterMs: 30_000 });
  });

  it("throws a ConnectorError that asks for a reconnect when the login expired", async () => {
    const { ctx } = fakeNetwork({ "POST /posts": () => new Response(null, { status: 401 }) });
    const error = await publish(ctx, []).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConnectorError);
    expect(error).toMatchObject({ isRetryable: false, needsReconnect: true, retryAfterMs: null });
  });

  it("reads the network's live allowance and the composer hints for a Channel", async () => {
    const { ctx } = fakeNetwork({ "GET /me/limits": () => Response.json({ posts_left: 7, posts_max: 50, resets: 1_000 }) });
    expect(await echoConnector.readAllowance!(ctx)).toEqual([{ action: "post", limit: 50, remainingCount: 7, resetAt: 1_000 }]);
    expect(await echoConnector.loadComposerHints!(ctx)).toMatchObject({ notices: ["Posting as @ana"] });
  });

  it("estimates its cost and adds its own validation", () => {
    const facts = [{ ...image }];
    expect(echoConnector.estimateCost!({ text: "Hi", media: facts, options: { audience: "public", tags: [] } })).toEqual({ post: 1, quota_unit: 10 });
    expect(echoConnector.validatePost!({ text: "Hi #news", media: [], options: { audience: "public", tags: ["news"] } })).toEqual(["A tag is already in the text as a hashtag."]);
  });
});

describe("options schema for the composer", () => {
  it("converts to JSON Schema with labels, and a must-choose field is required with no default", () => {
    expect(toOptionsJsonSchema(echoConnector)).toMatchObject({
      type: "object",
      properties: {
        audience: { enum: ["public", "followers"], title: "Who can see it" },
        tags: { type: "array", default: [], title: "Tags" },
      },
      required: ["audience"],
    });
    expect((toOptionsJsonSchema(echoConnector).properties as Record<string, JsonObject>).audience).not.toHaveProperty("default");
  });
});
