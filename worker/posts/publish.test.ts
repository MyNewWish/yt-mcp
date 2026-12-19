// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// Publishing a video through post_media and the upload queue (spec "Uploading a Post", seam 1).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChannelSummary, Page, PostDetail, PostSummary } from "../../shared/api";
import type { Connection } from "../../shared/domain";
import type { McpResults } from "../mcp/tools";
import { dirname } from "node:path";
import { prepareDataFolder } from "../node/node-app";
import { createDashboardCaller } from "../testing/api-client";
import { createFakeEnv } from "../testing/fake-env";
import { YOUTUBE_INSERT } from "../testing/fake-youtube";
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

describe("posting a video", () => {
  it("answers at once with uploading, then uploads and records where the video went", async () => {
    const answer = await world.callTool<McpResults["post_media"]>("post_media", { mediaId: (await world.uploadVideo()).id, channelId: rye.id, fields: { title: "Rye day" } });
    const postId = !answer.isError && "postId" in answer.value ? answer.value.postId : "";

    expect(answer).toEqual({ isError: false, value: { postId: expect.any(String), status: "uploading" } });
    expect(world.countUploads()).toBe(0);
    await world.env.UPLOADS.run();
    const { post, events } = await world.readPost(postId);

    expect(post).toMatchObject({ status: "done", channelId: rye.id, attemptCount: 1, videoId: world.youtube.videos[0]!.id, publishedAt: expect.any(Number) });
    expect(post.url).toBe(`https://www.youtube.com/watch?v=${post.videoId}`);
    expect(events.map((e) => e.type)).toEqual(["created", "done", "media_deleted"]);
  });

  it("posts the same video to two channels as two Posts", async () => {
    const video = await world.uploadVideo();

    const first = await world.postVideo(rye, { mediaId: video.id });
    const second = await world.postVideo(crumb, { mediaId: video.id });
    await world.env.UPLOADS.run();

    expect(first.post.id).not.toBe(second.post.id);
    expect([(await world.readPost(first.post.id)).post.status, (await world.readPost(second.post.id)).post.status]).toEqual(["done", "done"]);
    expect(world.countUploads()).toBe(2);
    expect(world.youtube.videos.map((v) => v.metadata.snippet.title)).toEqual(["Rye day", "Rye day"]);
  });

  it("uploads at most two Posts at once, oldest first, and the third when a place frees", async () => {
    const insert = world.youtube.routes[YOUTUBE_INSERT]!;
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    world.network.on(YOUTUBE_INSERT, async (request) => {
      await gate;
      return insert(request);
    });
    const posts = [];
    for (const title of ["first", "second", "third"]) posts.push(await world.postVideo(rye, { fields: { title } }));

    const running = world.env.UPLOADS.run();
    await vi.waitFor(() => expect(world.countUploads()).toBe(2));
    await new Promise((resolve) => setTimeout(resolve, 50));
    const startedWhileTwoRan = world.countUploads();
    const third = (await world.readPost(posts[2]!.post.id)).post;
    release();
    await running;

    expect(startedWhileTwoRan).toBe(2);
    expect(third).toMatchObject({ status: "uploading", attemptCount: 0 });
    expect(world.youtube.videos.map((v) => v.metadata.snippet.title).sort()).toEqual(["first", "second", "third"]);
    for (const { post } of posts) expect((await world.readPost(post.id)).post.status).toBe("done");
  });

  it("fails a Post a restart cut off, saying so, and Try again uploads it", async () => {
    const created = await world.postVideo(rye);

    // The server stops before the queue ran; the next start opens the same data folder.
    const restarted = createFakeEnv(dirname(world.env.MEDIA.dir));
    await prepareDataFolder(restarted, "http://localhost:8787");
    const call = createDashboardCaller(restarted);
    const failed = (await call<PostDetail>("GET", `/api/posts/${created.post.id}`)).body;
    await call("POST", `/api/posts/${created.post.id}/retry`, {});
    await restarted.UPLOADS.run();

    expect(failed.post).toMatchObject({ status: "failed", error: { message: "Interrupted by a restart. Press Try again." } });
    expect((await call<PostDetail>("GET", `/api/posts/${created.post.id}`)).body.post.status).toBe("done");
    expect(world.countUploads()).toBe(1);
  });

  it("records the upload when the database fails right after YouTube accepted the video", async () => {
    const insert = world.youtube.routes[YOUTUBE_INSERT]!;
    world.network.on(YOUTUBE_INSERT, async (request) => {
      world.env.DB.failNext = /^UPDATE posts/;
      return insert(request);
    });

    const created = await world.postVideo(rye);
    await world.env.UPLOADS.run();
    const { post } = await world.readPost(created.post.id);

    expect(world.countUploads()).toBe(1);
    expect(post).toMatchObject({ status: "done", videoId: world.youtube.videos[0]!.id });
  });

  it("fails the Post, saying why, when the database can't be read before the upload", async () => {
    const created = await world.postVideo(rye);

    world.env.DB.failNext = /^SELECT \* FROM posts WHERE id/;
    await world.env.UPLOADS.run();

    expect(world.countUploads()).toBe(0);
    expect((await world.readPost(created.post.id)).post).toMatchObject({ status: "failed", error: { message: expect.stringContaining("database") } });
  });

  it("fails a Post whose login is dead and asks for a reconnect, while a Post to another channel uploads", async () => {
    // Crumb Shots is also reached by a second sign-in; the first, the only one reaching Rye, is revoked.
    await connectOnly("UC_crumb");
    world.youtube.revokeSignIn(1);
    const video = await world.uploadVideo();

    const toRye = await world.postVideo(rye, { mediaId: video.id });
    const toCrumb = await world.postVideo(crumb, { mediaId: video.id });
    await world.env.UPLOADS.run();
    const failed = await world.readPost(toRye.post.id);
    const channels = (await world.call<ChannelSummary[]>("GET", "/api/channels")).body;

    expect((await world.readPost(toCrumb.post.id)).post.status).toBe("done");
    expect(world.youtube.videos).toHaveLength(1);
    expect(failed.post).toMatchObject({ status: "failed", retryBlock: "needs_reconnect", error: { message: expect.stringContaining("Reconnect"), needsReconnect: true } });
    expect(channels.find((c) => c.id === rye.id)?.status).toBe("needs_reconnect");
    expect(failed.events.map((e) => e.type)).toContain("failed");
  });

  it("sends the agent to the dashboard for a channel that must be reconnected first", async () => {
    world.env.DB.rows("UPDATE connections SET status = 'needs_reconnect' RETURNING id");

    const answer = await world.callTool<McpResults["post_media"]>("post_media", { mediaId: (await world.uploadVideo()).id, channelId: rye.id, fields: { title: "Rye day" } });

    expect(answer).toEqual({ isError: false, value: { needsBrowser: true, url: expect.stringMatching(/\/channels$/), message: expect.stringContaining("Reconnect") } });
    expect((await world.call<Page<PostSummary>>("GET", "/api/posts")).body.items).toEqual([]);
  });
});

describe("disconnecting a sign-in", () => {
  it("stops unfinished Posts to the channels only it reached, and says why, leaving other channels' Posts alone", async () => {
    // Rye is also reached by a second sign-in, so only Crumb Shots goes with the first.
    await connectOnly("UC_rye");
    const video = await world.uploadVideo();
    const toRye = await world.postVideo(rye, { mediaId: video.id });
    const toCrumb = await world.postVideo(crumb, { mediaId: video.id });
    const [, first] = (await world.call<Connection[]>("GET", "/api/connections")).body;

    expect((await world.call("DELETE", `/api/connections/${first!.id}`)).status).toBe(204);
    await world.env.UPLOADS.run();

    expect(world.youtube.videos).toHaveLength(1);
    expect((await world.readPost(toRye.post.id)).post.status).toBe("done");
    expect((await world.readPost(toCrumb.post.id)).post).toMatchObject({ status: "failed", error: { message: "The channel was disconnected." } });
  });
});

describe("the posts list", () => {
  it("lists posts newest first, a page at a time, with each one's channel and state", async () => {
    for (const title of ["first", "second", "third"]) await world.postVideo(rye, { fields: { title } });
    const uploading = (await world.call<Page<PostSummary>>("GET", "/api/posts?status=uploading")).body;
    await world.env.UPLOADS.run();

    const page1 = (await world.call<Page<PostSummary>>("GET", "/api/posts?limit=2")).body;
    const page2 = (await world.call<Page<PostSummary>>("GET", `/api/posts?limit=2&cursor=${page1.nextCursor}`)).body;
    const done = (await world.call<Page<PostSummary>>("GET", "/api/posts?status=done")).body;

    expect(uploading.items).toHaveLength(3);
    expect(page1.items.map((p) => p.title)).toEqual(["third", "second"]);
    expect(page2).toMatchObject({ items: [expect.objectContaining({ title: "first" })], nextCursor: null });
    expect(page1.items[0]).toMatchObject({ channelId: rye.id, channelLabel: "ryeandco", connectorId: "youtube", status: "done" });
    expect(done.items).toHaveLength(3);
  });

  it("deletes a post from yt-mcp and stops its upload", async () => {
    const created = await world.postVideo(rye);

    const removed = await world.call("DELETE", `/api/posts/${created.post.id}`);
    await world.env.UPLOADS.run();
    const missing = await world.call("GET", `/api/posts/${created.post.id}`);

    expect(removed.status).toBe(204);
    expect(missing.status).toBe(404);
    expect(world.countUploads()).toBe(0);
  });
});
