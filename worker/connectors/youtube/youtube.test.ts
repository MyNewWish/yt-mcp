// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

import { beforeEach, describe, expect, it } from "vitest";
import type { ChannelId, ChannelRecord, ConnectionId, JsonObject } from "../../../shared/domain";
import { DEFAULT_FIELD_SETTINGS } from "../../../shared/domain";
import type { ConnectorContext, MediaHandle, Published } from "../../connector";
import { createFakeNetwork } from "../../testing/fake-network";
import { createFakeYouTube, YOUTUBE_INSERT, YOUTUBE_SET_THUMBNAIL } from "../../testing/fake-youtube";
import { describeConnectorContract } from "../../testing/connector-contract";
import { createTestMedia } from "../../testing/test-media";
import { youtubeConnector } from "./youtube";

const fakeYouTube = createFakeYouTube();
beforeEach(() => fakeYouTube.reset());

const app = { clientId: "123-abc.apps.googleusercontent.com", clientSecret: "GOCSPX-secret" };
const DAY_MS = 86_400_000;
const MB = 1024 * 1024;
const channel: ChannelRecord = {
  id: "ch_yt" as ChannelId,
  connectionId: "con_yt" as ConnectionId,
  isPaused: false,
  fieldSettings: DEFAULT_FIELD_SETTINGS,
  connectorId: "youtube",
  platformUserId: "UC_rye",
  label: "Rye & Co.",
  username: "ryeandco",
  displayName: "Rye & Co.",
  avatarUrl: null,
  status: "active",
  reconnectAt: null,
  createdAt: 0,
  tokens: { accessToken: "ya29.first", refreshToken: "1//refresh", expiresAt: Date.now() + 3_000_000, refreshExpiresAt: Date.now() + 6 * DAY_MS, secret: null },
  meta: {},
};
const options = { title: "Shaping rye" };

describeConnectorContract({
  connector: youtubeConnector,
  app,
  channel,
  connect: { callback: { code: "4/auth-code", state: "s" }, routes: fakeYouTube.routes },
  refresh: { routes: fakeYouTube.routes },
  // YouTube posts only video: the "text post" is a short video whose text is its description.
  textPost: { text: "Fresh rye loaves this Saturday", media: [createTestMedia({ type: "video/mp4", sizeBytes: 2 * MB })], options, routes: fakeYouTube.routes },
  videoPost: {
    text: "How we shape rye",
    media: [createTestMedia({ type: "video/mp4", sizeBytes: 20 * MB })],
    options,
    interruptedRoute: YOUTUBE_INSERT,
    routes: fakeYouTube.routes,
  },
  createPostRoute: YOUTUBE_INSERT,
  unauthorizedResponse: () => Response.json({ error: { code: 401, message: "Invalid Credentials", errors: [{ reason: "authError" }] } }, { status: 401 }),
  rejectedResponse: () => Response.json({ error: { code: 400, message: "The request metadata specifies an invalid video title.", errors: [{ reason: "invalidTitle" }] } }, { status: 400 }),
});

describe("YouTube specifics", () => {
  function createContext() {
    const network = createFakeNetwork(fakeYouTube.routes);
    const ctx: ConnectorContext = { app, channel: structuredClone(channel), fetch: network.fetch };
    return { network, ctx };
  }

  function publish(ctx: ConnectorContext, input: { text: string; media: MediaHandle[]; options: JsonObject; optionMedia?: Record<string, MediaHandle> }): Promise<Published> {
    return youtubeConnector.publish(ctx, { ...input, options: youtubeConnector.options.parse(input.options) });
  }

  it("makes a Channel of every channel the Google account manages", async () => {
    const network = createFakeNetwork(fakeYouTube.routes);

    const channels = await (youtubeConnector.connect as Extract<typeof youtubeConnector.connect, { kind: "oauth" }>).exchangeCode({ app, redirectUri: "https://yt-mcp.example/oauth/youtube/callback", code: "c", codeVerifier: "v", params: new URLSearchParams(), fetch: network.fetch });

    expect(channels.map((a) => [a.platformUserId, a.displayName, a.username])).toEqual([
      ["UC_rye", "Rye & Co.", "ryeandco"],
      ["UC_crumb", "Crumb Shots", "crumbshots"],
    ]);
  });

  it("knows a login of an app in Testing dies after 7 days, and one In production doesn't", async () => {
    const network = createFakeNetwork(fakeYouTube.routes);
    const connect = youtubeConnector.connect as Extract<typeof youtubeConnector.connect, { kind: "oauth" }>;
    const input = { redirectUri: "https://yt-mcp.example/oauth/youtube/callback", code: "c", codeVerifier: "v", params: new URLSearchParams(), fetch: network.fetch };

    const [testing] = await connect.exchangeCode({ ...input, app });
    const [production] = await connect.exchangeCode({ ...input, app: { ...app, publishingStatus: "In production" } });

    expect(testing!.tokens.refreshExpiresAt! - Date.now()).toBeGreaterThan(7 * DAY_MS - 60_000);
    expect(testing!.tokens.refreshExpiresAt! - Date.now()).toBeLessThanOrEqual(7 * DAY_MS);
    expect(production!.tokens.refreshExpiresAt).toBeNull();
  });

  it("keeps the refresh token and its deadline when renewing", async () => {
    const { ctx } = createContext();

    const tokens = await youtubeConnector.tokenRefresh!.refreshTokens(ctx);

    expect(tokens).toMatchObject({ accessToken: "ya29.renewed", refreshToken: "1//refresh", refreshExpiresAt: channel.tokens.refreshExpiresAt });
  });

  it("sends the title, description, tags, visibility, made-for-kids and category", async () => {
    const { ctx } = createContext();

    const result = await publish(ctx, {
      text: "Our weekend bake",
      media: [createTestMedia({ type: "video/mp4" })],
      options: { title: "Rye day", tags: "bread, rye ,, baking", privacy: "unlisted", isMadeForKids: true, categoryId: "26" },
    });

    expect(result).toMatchObject({ platformPostId: fakeYouTube.videos[0]?.id, url: `https://www.youtube.com/watch?v=${fakeYouTube.videos[0]?.id}`, spent: { upload: 1 } });
    expect(fakeYouTube.videos[0]?.metadata).toEqual({
      snippet: { title: "Rye day", description: "Our weekend bake", tags: ["bread", "rye", "baking"], categoryId: "26" },
      status: { privacyStatus: "unlisted", selfDeclaredMadeForKids: true },
    });
  });

  it("needs a title, and refuses one YouTube won't take", () => {
    expect(youtubeConnector.options.safeParse({}).success).toBe(false);
    expect(youtubeConnector.options.safeParse({ title: "x".repeat(101) }).success).toBe(false);
    expect(youtubeConnector.options.safeParse({ title: "a <b>" }).success).toBe(false);
    expect(youtubeConnector.options.parse({ title: "Rye" })).toMatchObject({ privacy: "public", isMadeForKids: false });
  });

  it("streams the whole video in one upload", async () => {
    const { ctx, network } = createContext();

    await publish(ctx, { text: "", media: [createTestMedia({ type: "video/mp4", sizeBytes: 20 * MB })], options });

    expect(fakeYouTube.videos.map((v) => v.sizeBytes)).toEqual([20 * MB]);
    expect(network.requests.filter((r) => `${r.method} ${r.url.origin}${r.url.pathname}` === YOUTUBE_INSERT)).toHaveLength(1);
  });

  it("fails a dropped upload as a network error, without sending it again", async () => {
    const { ctx, network } = createContext();
    network.on(YOUTUBE_INSERT, () => {
      throw new TypeError("Network connection lost.");
    });

    const error = await publish(ctx, { text: "", media: [createTestMedia({ type: "video/mp4" })], options }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(Error);
    expect(network.requests.filter((r) => `${r.method} ${r.url.origin}${r.url.pathname}` === YOUTUBE_INSERT)).toHaveLength(1);
  });

  it("sets the custom thumbnail after the upload", async () => {
    const { ctx } = createContext();
    const thumbnail = createTestMedia({ type: "image/jpeg", sizeBytes: 300_000 }, "media_thumb");

    const result = await publish(ctx, { text: "", media: [createTestMedia({ type: "video/mp4" })], options: { ...options, thumbnailMediaId: "media_thumb" }, optionMedia: { thumbnailMediaId: thumbnail } });

    const videoId = fakeYouTube.videos[0]?.id;
    expect(result).toMatchObject({ platformPostId: videoId, spent: { upload: 1, quota_unit: 50 } });
    expect(fakeYouTube.thumbnails).toEqual([{ videoId, sizeBytes: 300_000 }]);
  });

  it("keeps the video published when YouTube refuses the thumbnail", async () => {
    const { ctx, network } = createContext();
    network.on(YOUTUBE_SET_THUMBNAIL, () => Response.json({ error: { code: 403, message: "The authenticated user doesn't have permissions to upload and set custom video thumbnails.", errors: [{ reason: "forbidden" }] } }, { status: 403 }));
    const thumbnail = createTestMedia({ type: "image/png" }, "media_thumb");

    const result = await publish(ctx, { text: "", media: [createTestMedia({ type: "video/mp4" })], options: { ...options, thumbnailMediaId: "media_thumb" }, optionMedia: { thumbnailMediaId: thumbnail } });

    expect(result).toMatchObject({ platformPostId: fakeYouTube.videos[0]?.id, spent: { upload: 1 } });
  });

  it("says when the quota resets when it's used up", async () => {
    const { ctx, network } = createContext();
    network.on(YOUTUBE_INSERT, () => Response.json({ error: { code: 403, message: "The request cannot be completed because you have exceeded your quota.", errors: [{ reason: "quotaExceeded" }] } }, { status: 403 }));

    const result = publish(ctx, { text: "", media: [createTestMedia({ type: "video/mp4" })], options });

    await expect(result).rejects.toMatchObject({ isRetryable: true, message: expect.stringContaining("midnight Pacific") });
  });

  it("counts the thumbnail against the daily quota", () => {
    const video = createTestMedia({ type: "video/mp4" });
    const base = { text: "", media: [video] };

    expect(youtubeConnector.estimateCost!({ ...base, options: youtubeConnector.options.parse(options) })).toEqual({ upload: 1 });
    expect(youtubeConnector.estimateCost!({ ...base, options: youtubeConnector.options.parse({ ...options, thumbnailMediaId: "m" }) }).quota_unit).toBeGreaterThanOrEqual(50);
  });
});
