// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// Posting one video to several Channels from the dashboard's Post a video page (POST /api/posts, seam 1).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActivityEntry, ApiError, ChannelSummary, Page, PostSummary } from "../../shared/api";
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

/** Posts a fresh video to these Channels with these fields per Channel. */
async function post(channels: ChannelSummary[], fieldsFor: (channel: ChannelSummary) => Record<string, unknown> = () => ({ title: "Rye day" })) {
  const video = await world.uploadVideo();
  const fieldsByChannel = Object.fromEntries(channels.map((c) => [c.id, fieldsFor(c)]));
  return { video, answer: await world.call<{ posts: PostSummary[] } & ApiError>("POST", "/api/posts", { mediaId: video.id, channelIds: channels.map((c) => c.id), fieldsByChannel }) };
}

const listPosts = async () => (await world.call<Page<PostSummary>>("GET", "/api/posts")).body.items;

describe("posting from the dashboard", () => {
  it("posts one video to two channels as two Posts, each uploaded to YouTube", async () => {
    const { answer } = await post([rye, crumb]);
    await world.env.UPLOADS.run();

    expect(answer.status).toBe(200);
    expect(answer.body.posts.map((p) => [p.channelId, p.status])).toEqual([[rye.id, "uploading"], [crumb.id, "uploading"]]);
    expect(world.countUploads()).toBe(2);
    expect(world.youtube.videos.map((v) => v.metadata.snippet.title)).toEqual(["Rye day", "Rye day"]);
    expect((await listPosts()).map((p) => p.status)).toEqual(["done", "done"]);
  });

  it("refuses the whole request when one channel misses a mandatory field, naming the channel and field, and makes no Post", async () => {
    await world.call("PATCH", `/api/channels/${crumb.id}`, { fieldSettings: { mandatory: ["title", "tags"], defaults: {} } });

    const { answer } = await post([rye, crumb]);

    expect(answer.status).toBe(400);
    expect(answer.body.error).toMatchObject({ code: "validation", field: `fieldsByChannel.${crumb.id}.tags`, message: expect.stringContaining("crumbshots") });
    expect(await listPosts()).toEqual([]);
  });

  it("takes every field, not only the mandatory ones, over the channel's defaults", async () => {
    await world.call("PATCH", `/api/channels/${rye.id}`, { fieldSettings: { mandatory: ["title"], defaults: { privacy: "unlisted", tags: "bread" } } });

    const { answer } = await post([rye], () => ({ title: "Rye day", description: "How we shape rye", tags: "rye, sourdough", privacy: "private", isMadeForKids: true, categoryId: "26" }));
    await world.env.UPLOADS.run();

    expect(answer.status).toBe(200);
    expect(world.youtube.videos.map((v) => v.metadata)).toEqual([
      {
        snippet: { title: "Rye day", description: "How we shape rye", tags: ["rye", "sourdough"], categoryId: "26" },
        status: { privacyStatus: "private", selfDeclaredMadeForKids: true, containsSyntheticMedia: true },
      },
    ]);
  });

  it("keeps the channel's default for a field left empty, and still checks each field's rules", async () => {
    await world.call("PATCH", `/api/channels/${rye.id}`, { fieldSettings: { mandatory: ["title"], defaults: { privacy: "unlisted" } } });

    const tooLong = await post([rye], () => ({ title: "Rye day", description: "x".repeat(5001) }));
    const { answer } = await post([rye], () => ({ title: "Rye day", description: "", privacy: null }));
    await world.env.UPLOADS.run();

    expect(tooLong.answer.status).toBe(400);
    expect(tooLong.answer.body.error.field).toBe(`fieldsByChannel.${rye.id}.description`);
    expect(answer.status).toBe(200);
    expect(world.youtube.videos[0]?.metadata.status).toMatchObject({ privacyStatus: "unlisted" });
  });

  it("refuses a paused channel", async () => {
    await world.call("PATCH", `/api/channels/${crumb.id}`, { isPaused: true });

    const { answer } = await post([rye, crumb]);

    expect(answer.status).toBe(404);
    expect(answer.body.error).toMatchObject({ code: "not_found", field: "channelIds" });
    expect(await listPosts()).toEqual([]);
  });

  it("records each Post in the Activity as the dashboard's, naming its channel and video", async () => {
    const { video, answer } = await post([rye, crumb]);

    const entries = (await world.call<Page<ActivityEntry>>("GET", "/api/activity")).body.items.filter((e) => e.action === "post_create");

    expect(entries.map((e) => ({ via: e.via, id: e.target?.id, detail: e.detail })).reverse()).toEqual(
      answer.body.posts.map((p) => ({ via: "dashboard", id: p.id, detail: { channelId: p.channelId, mediaId: video.id } })),
    );
  });
});
