// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// Publishing a video post now, through the Worker and the Delivery alarms (spec, seam 1).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChannelSummary, ApiError, Page, PostDetail, PostSummary } from "../../shared/api";
import type { Connection } from "../../shared/domain";
import { YOUTUBE_START_UPLOAD, YOUTUBE_UPLOAD } from "../testing/fake-youtube";
import { createPostingHarness, type PostingHarness } from "../testing/posting-harness";

let world: PostingHarness;
let rye: ChannelSummary;
let crumb: ChannelSummary;

beforeEach(async () => {
  world = await createPostingHarness();
  const channels = await world.connectYouTube();
  rye = channels.find((c) => c.label === "ryeandco")!;
  crumb = channels.find((c) => c.label === "crumbshots")!;
});
afterEach(() => vi.unstubAllGlobals());

/** Signs in once more, reaching only this channel. */
async function connectOnly(platformId: string): Promise<void> {
  world.youtube.channels = world.youtube.channels.filter((c) => c.id === platformId);
  await world.connectYouTube();
}

async function publishNow(text: string, channels: ChannelSummary[]): Promise<PostDetail> {
  const { status, body } = await world.postVideo(channels, { text });
  expect(status).toBe(200);
  return body;
}

/** A post body that is valid apart from the text and channels given, for checks that read the error. */
async function buildPostBody(text: string, channelIds: string[]): Promise<Record<string, unknown>> {
  return { text, mediaIds: [(await world.uploadVideo()).id], channelIds, optionsByConnector: { youtube: { title: "Rye day" } }, schedule: { kind: "now" } };
}

/** Whether a request to the upload route sends bytes, rather than asks how many arrived. */
const isSendingBytes = (request: Request) => !(request.headers.get("content-range") ?? "").startsWith("bytes */");

describe("publishing a video post now", () => {
  it("posts to two YouTube channels and records where each went", async () => {
    const created = await publishNow("Fresh rye loaves this Saturday", [rye, crumb]);
    await world.env.DELIVERY.runAlarms();
    const { post, deliveries, events } = await world.readPost(created.post.id);

    expect(created.post.status).toBe("publishing");
    expect(created.deliveries.map((d) => d.status)).toEqual(["pending", "pending"]);
    expect(post).toMatchObject({ status: "published", publishedAt: expect.any(Number) });
    expect(deliveries.map((d) => [d.channelId, d.status, d.attemptCount])).toEqual([
      [rye.id, "published", 1],
      [crumb.id, "published", 1],
    ]);
    expect(deliveries.every((d) => d.url?.startsWith("https://www.youtube.com/watch?v="))).toBe(true);
    expect(world.youtube.videos.map((v) => [v.metadata.snippet.title, v.metadata.snippet.description])).toEqual([
      ["Rye day", "Fresh rye loaves this Saturday"],
      ["Rye day", "Fresh rye loaves this Saturday"],
    ]);
    expect(events.map((e) => e.type)).toEqual(["created", "publishing", "published", "published", "media_deleted"]);
  });

  it("never uploads again when the database fails right after YouTube accepted the video", async () => {
    const upload = world.youtube.routes[YOUTUBE_UPLOAD]!;
    world.network.on(YOUTUBE_UPLOAD, async (request) => {
      if (isSendingBytes(request)) world.env.DB.failNext = /^UPDATE deliveries/;
      return upload(request);
    });

    const created = await publishNow("Only once", [rye]);
    await world.env.DELIVERY.runAlarms();
    const { post, deliveries } = await world.readPost(created.post.id);

    expect(world.countUploadStarts()).toBe(1);
    expect(world.youtube.videos).toHaveLength(1);
    expect(deliveries[0]).toMatchObject({ status: "published", platformPostId: world.youtube.videos[0]!.id });
    expect(post.status).toBe("published");
  });

  it("asks the upload session before re-sending when YouTube's answer was lost, across a database outage", async () => {
    const upload = world.youtube.routes[YOUTUBE_UPLOAD]!;
    let sendCount = 0;
    world.network.on(YOUTUBE_UPLOAD, async (request) => {
      if (!isSendingBytes(request)) return upload(request);
      sendCount++;
      await upload(request);
      // The video landed, but the answer never arrived; then the database blips while the wait is saved.
      world.env.DB.failNext = /^UPDATE deliveries/;
      return new Response("bad gateway", { status: 502 });
    });

    const created = await publishNow("Lost answer", [rye]);
    await world.env.DELIVERY.runAlarms();
    const { deliveries } = await world.readPost(created.post.id);

    expect(sendCount).toBe(1);
    expect(world.countUploadStarts()).toBe(1);
    expect(world.youtube.videos).toHaveLength(1);
    expect(deliveries[0]?.status).toBe("published");
  });

  it("re-arms itself when the database is down, and publishes once it is back", async () => {
    const created = await publishNow("Patience", [rye]);
    const deliveryId = created.deliveries[0]!.id;

    world.env.DB.failNext = /^SELECT \* FROM deliveries WHERE id/;
    await world.env.DELIVERY.runAlarms({ until: Date.now() });

    expect(world.countUploadStarts()).toBe(0);
    expect(world.env.DELIVERY.readAlarm(deliveryId)).toBeGreaterThan(Date.now());
    await world.env.DELIVERY.runAlarms();
    expect((await world.readPost(created.post.id)).post.status).toBe("published");
  });

  it("fails a Delivery whose login is dead, asks for a reconnect, and still publishes the others", async () => {
    // Crumb Shots is also reached by a second sign-in; the first, the only one reaching Rye, is revoked.
    await connectOnly("UC_crumb");
    world.youtube.revokeSignIn(1);

    const created = await publishNow("Half and half", [rye, crumb]);
    await world.env.DELIVERY.runAlarms();
    const { post, deliveries, events } = await world.readPost(created.post.id);
    const channels = (await world.call<ChannelSummary[]>("GET", "/api/channels")).body;
    const failed = deliveries.find((d) => d.status === "failed");

    expect(post.status).toBe("partial");
    expect(world.youtube.videos).toHaveLength(1);
    expect(failed).toMatchObject({
      retryBlock: "needs_reconnect",
      error: { message: expect.stringContaining("Reconnect"), needsReconnect: true },
    });
    expect(channels.find((a) => a.id === failed?.channelId)?.status).toBe("needs_reconnect");
    expect(events.map((e) => e.type)).toContain("failed");
  });
});

describe("disconnecting a sign-in", () => {
  it("stops unfinished Deliveries to the channels only it reached, and says why, leaving other channels' Deliveries alone", async () => {
    // Rye is also reached by a second sign-in, so only Crumb Shots goes with the first.
    await connectOnly("UC_rye");
    const created = await publishNow("Before you go", [rye, crumb]);
    const [, first] = (await world.call<Connection[]>("GET", "/api/connections")).body;

    expect((await world.call("DELETE", `/api/connections/${first!.id}`)).status).toBe(204);
    await world.env.DELIVERY.runAlarms();
    const { post, deliveries } = await world.readPost(created.post.id);

    expect(world.youtube.videos).toHaveLength(1);
    expect(deliveries.find((d) => d.channelId === rye.id)?.status).toBe("published");
    expect(deliveries.find((d) => d.channelId === crumb.id)).toMatchObject({ status: "failed", error: { message: "The channel was disconnected." } });
    expect(post.status).toBe("partial");
  });
});

describe("checking a post before it is accepted", () => {
  it("refuses text longer than a chosen Connector allows, naming the Connector", async () => {
    const { status, body } = await world.call<ApiError>("POST", "/api/posts", await buildPostBody("a".repeat(5001), [rye.id]));

    expect(status).toBe(400);
    expect(body.error).toMatchObject({ code: "validation", field: "text", message: expect.stringContaining("YouTube") });
  });

  it("asks for text or a file, and for at least one channel", async () => {
    const empty = await world.call<ApiError>("POST", "/api/posts", { ...(await buildPostBody("  ", [rye.id])), mediaIds: [] });
    const nobody = await world.call<ApiError>("POST", "/api/posts", await buildPostBody("hi", []));
    const stranger = await world.call<ApiError>("POST", "/api/posts", await buildPostBody("hi", ["ch_nope"]));

    expect(empty.body.error).toMatchObject({ code: "validation", field: "text" });
    expect(nobody.body.error).toMatchObject({ code: "validation", field: "channelIds" });
    expect(stranger.body.error).toMatchObject({ code: "validation", field: "channelIds" });
  });

  it("refuses a channel that must be reconnected first", async () => {
    world.env.DB.rows("UPDATE connections SET status = 'needs_reconnect' RETURNING id");

    const { status, body } = await world.call<ApiError>("POST", "/api/posts", await buildPostBody("hi", [rye.id]));

    expect(status).toBe(409);
    expect(body.error.code).toBe("needs_reconnect");
  });
});

describe("the posts list", () => {
  it("lists posts newest first, a page at a time, with each Delivery's state", async () => {
    for (const text of ["first", "second", "third"]) await publishNow(text, [rye]);
    await world.env.DELIVERY.runAlarms();

    const page1 = (await world.call<Page<PostSummary>>("GET", "/api/posts?limit=2")).body;
    const page2 = (await world.call<Page<PostSummary>>("GET", `/api/posts?limit=2&cursor=${page1.nextCursor}`)).body;
    const published = (await world.call<Page<PostSummary>>("GET", "/api/posts?status=published")).body;

    expect(page1.items.map((p) => p.text)).toEqual(["third", "second"]);
    expect(page2).toMatchObject({ items: [expect.objectContaining({ text: "first" })], nextCursor: null });
    expect(page1.items[0]?.deliveries).toEqual([expect.objectContaining({ channelId: rye.id, connectorId: "youtube", status: "published" })]);
    expect(published.items).toHaveLength(3);
  });

  it("deletes a post from yt-mcp and stops its Deliveries", async () => {
    const created = await publishNow("Never mind", [rye]);

    const removed = await world.call("DELETE", `/api/posts/${created.post.id}`);
    await world.env.DELIVERY.runAlarms();
    const missing = await world.call("GET", `/api/posts/${created.post.id}`);

    expect(removed.status).toBe(204);
    expect(missing.status).toBe(404);
    expect(world.countUploadStarts()).toBe(0);
  });
});
