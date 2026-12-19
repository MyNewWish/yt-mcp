// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// When stored videos are deleted: after their Posts are done, with a deleted Post, and when never posted (spec "Media cleanup", seam 1).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChannelSummary, PostDetail } from "../../shared/api";
import type { Media } from "../../shared/domain";
import { listMediaFiles } from "../testing/fake-env";
import { YOUTUBE_INSERT } from "../testing/fake-youtube";
import { createPostingHarness, type PostingHarness } from "../testing/posting-harness";
import { runUpkeep } from "../testing/run-upkeep";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

let world: PostingHarness;
let ana: ChannelSummary;
let bo: ChannelSummary;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  world = await createPostingHarness();
  [ana, bo] = (await world.connectYouTube()) as [ChannelSummary, ChannelSummary];
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Uploads a video with the small WebP preview the browser makes. */
async function uploadVideo(): Promise<Media> {
  const media = await world.uploadVideo();
  const { body } = await world.call<Media>("PUT", `/api/media/${media.id}/thumbnail`, new Uint8Array(200), { "content-type": "image/webp" });
  return body;
}

async function uploadImage(): Promise<Media> {
  return (await world.call<Media>("POST", "/api/media", new Uint8Array(1024), { "content-type": "image/jpeg", "content-length": "1024", "x-filename": "cover.jpg" })).body;
}

/** Runs every queued upload to its end. */
function runUploads(): Promise<void> {
  return world.env.UPLOADS.run();
}

/** Makes YouTube refuse these uploads (counted from 1), for good; the others go through. */
function refuseUploads(...numbers: number[]) {
  const startUpload = world.youtube.routes[YOUTUBE_INSERT]!;
  let count = 0;
  world.network.on(YOUTUBE_INSERT, (request) =>
    numbers.includes(++count)
      ? Response.json({ error: { code: 400, message: "Invalid video", errors: [{ reason: "invalidVideoMetadata", message: "Invalid video" }] } }, { status: 400 })
      : startUpload(request),
  );
}

/** What stays of a deleted video: the small preview the dashboard shows. */
const PREVIEW_ONLY = [expect.stringMatching(/\.webp$/)];

function storedKeys(): string[] {
  return listMediaFiles(world.env);
}

describe("a done Post", () => {
  it("deletes its video and thumbnail image, and keeps the preview and YouTube's link", async () => {
    const [video, cover] = [await uploadVideo(), await uploadImage()];
    await world.call("PATCH", `/api/channels/${ana.id}`, { fieldSettings: { mandatory: ["title", "thumbnailMediaId"], defaults: {} } });
    const { post } = await world.postVideo(ana, { mediaId: video.id, fields: { title: "Rye day", thumbnailMediaId: cover.id } });

    // The thumbnail is set once YouTube has processed the video, a few 30-second checks later.
    vi.useFakeTimers({ toFake: ["Date", "setTimeout"] });
    const run = runUploads();
    await vi.waitFor(async () => expect((await world.readPost(post.id)).post.videoId).not.toBeNull());
    await vi.advanceTimersByTimeAsync(2 * MINUTE_MS);
    await run;
    const detail = await world.readPost(post.id);

    expect(detail.post.status).toBe("done");
    expect(world.youtube.thumbnails).toHaveLength(1);
    expect(detail.post.url).toMatch(/^https:\/\/www\.youtube\.com\/watch\?v=/);
    expect(detail.post.mediaDeletedAt).not.toBeNull();
    expect(storedKeys()).toEqual(PREVIEW_ONLY);
    expect(detail.media.map((m) => [m.id, m.url, m.deletedAt !== null]).sort()).toEqual([[cover.id, null, true], [video.id, null, true]].sort());
    expect(detail.media.find((m) => m.id === video.id)?.thumbnailUrl).not.toBeNull();
    expect(detail.events.map((e) => e.type)).toContain("media_deleted");
  });

  it("keeps a video two Posts use until both are done", async () => {
    refuseUploads(1);
    const video = await uploadVideo();
    // One at a time, so the refused upload is always the first Post's.
    const { post: failed } = await world.postVideo(ana, { mediaId: video.id });
    await runUploads();
    await world.postVideo(bo, { mediaId: video.id });
    await runUploads();
    const keptKeys = storedKeys().length;
    await world.call("POST", `/api/posts/${failed.id}/retry`);
    await runUploads();

    expect(keptKeys).toBe(2);
    expect((await world.readPost(failed.id)).post.status).toBe("done");
    expect(storedKeys()).toEqual(PREVIEW_ONLY);
  });
});

describe("a failed Post", () => {
  it("keeps its video, so a dashboard retry needs no new upload", async () => {
    refuseUploads(1);
    const { post } = await world.postVideo(ana, { mediaId: (await uploadVideo()).id });
    await runUploads();
    const failed = await world.readPost(post.id);

    vi.setSystemTime(Date.now() + 3 * 24 * HOUR_MS);
    await runUpkeep(world.env);
    const retry = await world.call<PostDetail>("POST", `/api/posts/${post.id}/retry`);
    await runUploads();

    expect(failed.post.status).toBe("failed");
    expect(failed.media[0]?.url).not.toBeNull();
    expect(retry.status).toBe(200);
    expect((await world.readPost(post.id)).post.status).toBe("done");
    expect(world.countUploads()).toBe(2);
  });

  it("deleted from the dashboard, removes its video unless another Post uses it", async () => {
    refuseUploads(1, 2);
    const video = await uploadVideo();
    const first = await world.postVideo(ana, { mediaId: video.id });
    const second = await world.postVideo(bo, { mediaId: video.id });
    await runUploads();

    await world.call("DELETE", `/api/posts/${first.post.id}`);
    const keptKeys = storedKeys().length;
    await world.call("DELETE", `/api/posts/${second.post.id}`);

    expect(keptKeys).toBe(2);
    expect(storedKeys()).toEqual([]);
  });

  it("can have just its video deleted, which keeps the Post and blocks its retry", async () => {
    refuseUploads(1);
    const { post } = await world.postVideo(ana, { mediaId: (await uploadVideo()).id });
    await runUploads();

    const deleted = await world.call<PostDetail>("DELETE", `/api/posts/${post.id}/media`);
    const retry = await world.call("POST", `/api/posts/${post.id}/retry`);

    expect(deleted.status).toBe(200);
    expect(deleted.body.post).toMatchObject({ status: "failed", retryBlock: "media_deleted", mediaDeletedAt: expect.any(Number) });
    expect(storedKeys()).toEqual(PREVIEW_ONLY);
    expect(retry.status).toBe(409);
  });

  it("keeps a video another Post still uploads when one failed Post's video is deleted", async () => {
    refuseUploads(1);
    const video = await uploadVideo();
    const { post } = await world.postVideo(ana, { mediaId: video.id });
    await runUploads();
    await world.postVideo(bo, { mediaId: video.id });

    await world.call("DELETE", `/api/posts/${post.id}/media`);

    expect(storedKeys().length).toBe(2);
  });

  it("refuses to delete the video of a Post that isn't failed", async () => {
    const { post } = await world.postVideo(ana, { mediaId: (await uploadVideo()).id });

    const answer = await world.call("DELETE", `/api/posts/${post.id}/media`);

    expect(answer.status).toBe(409);
    expect(storedKeys().length).toBe(2);
  });
});

describe("media no Post needs", () => {
  it("is deleted 7 days after its upload when every Post using it failed, and not before", async () => {
    refuseUploads(1);
    const start = Date.now();
    const { post } = await world.postVideo(ana, { mediaId: (await uploadVideo()).id });
    await runUploads();

    vi.setSystemTime(start + 6 * DAY_MS);
    await runUpkeep(world.env);
    const before = storedKeys().length;
    vi.setSystemTime(start + 7 * DAY_MS + MINUTE_MS);
    await runUpkeep(world.env);
    const detail = await world.readPost(post.id);

    expect(before).toBe(2);
    expect(storedKeys()).toEqual(PREVIEW_ONLY);
    expect(detail.media[0]?.deletedAt).not.toBeNull();
    expect(detail.post).toMatchObject({ status: "failed", retryBlock: "media_deleted" });
  });

  it("is deleted 7 days after its upload when one Post using it is done and another failed", async () => {
    refuseUploads(1);
    const start = Date.now();
    const video = await uploadVideo();
    const failed = await world.postVideo(ana, { mediaId: video.id });
    await runUploads();
    const done = await world.postVideo(bo, { mediaId: video.id });
    await runUploads();

    vi.setSystemTime(start + 6 * DAY_MS);
    await runUpkeep(world.env);
    const before = storedKeys().length;
    vi.setSystemTime(start + 7 * DAY_MS + MINUTE_MS);
    await runUpkeep(world.env);

    expect([(await world.readPost(failed.post.id)).post.status, (await world.readPost(done.post.id)).post.status]).toEqual(["failed", "done"]);
    expect(before).toBe(2);
    expect(storedKeys()).toEqual(PREVIEW_ONLY);
    expect((await world.readPost(failed.post.id)).post).toMatchObject({ retryBlock: "media_deleted" });
  });

  it("keeps a 7-day-old video a Post is still uploading, even if another Post using it failed", async () => {
    refuseUploads(1);
    const start = Date.now();
    const video = await uploadVideo();
    await world.postVideo(ana, { mediaId: video.id });
    await runUploads();
    await world.postVideo(bo, { mediaId: video.id });

    vi.setSystemTime(start + 8 * DAY_MS);
    await runUpkeep(world.env);

    expect(storedKeys().length).toBe(2);
  });

  it("is removed 7 days after its upload when never posted, and not before", async () => {
    const start = Date.now();
    await uploadVideo();

    vi.setSystemTime(start + 7 * DAY_MS - MINUTE_MS);
    await runUpkeep(world.env);
    const before = storedKeys().length;
    vi.setSystemTime(start + 7 * DAY_MS + MINUTE_MS);
    await runUpkeep(world.env);

    expect(before).toBe(2);
    expect(storedKeys()).toEqual([]);
  });
});
