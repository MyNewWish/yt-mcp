// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// When media is deleted, what stays behind, and posting again without it (spec "Media lifecycle", seam 1).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AccountSummary, ApiError, PostDetail } from "../../shared/api";
import type { Media } from "../../shared/domain";
import { YOUTUBE_START_UPLOAD } from "../testing/fake-youtube";
import { createPostingHarness, type PostingHarness } from "../testing/posting-harness";
import { runUpkeep } from "../testing/run-upkeep";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

let world: PostingHarness;
let ana: AccountSummary;
let bo: AccountSummary;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  world = await createPostingHarness();
  [ana, bo] = (await world.connectYouTube()) as [AccountSummary, AccountSummary];
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function uploadVideo(): Promise<Media> {
  const media = await world.uploadVideo();
  const { body } = await world.call<Media>("PUT", `/api/media/${media.id}/thumbnail`, new Uint8Array(200), { "content-type": "image/webp" });
  return body;
}

async function post(accounts: AccountSummary[], media: Media[], schedule: object = { kind: "now" }): Promise<PostDetail> {
  const { body } = await world.call<PostDetail>("POST", "/api/posts", {
    text: "Rye is back",
    accountIds: accounts.map((a) => a.id),
    mediaIds: media.map((m) => m.id),
    optionsByConnector: { youtube: { title: "Rye day" } },
    schedule,
  });
  if ((schedule as { kind: string }).kind === "now") await world.env.DELIVERY.runAlarms();
  return world.readPost(body.post.id);
}

/** Makes YouTube refuse the second upload it is sent, for good; the others go through. */
function refuseSecondUpload() {
  const startUpload = world.youtube.routes[YOUTUBE_START_UPLOAD]!;
  let count = 0;
  world.network.on(YOUTUBE_START_UPLOAD, (request) =>
    ++count === 2 ? Response.json({ error: { code: 400, message: "Invalid video", errors: [{ reason: "invalidVideoMetadata", message: "Invalid video" }] } }, { status: 400 }) : startUpload(request),
  );
}

async function runCron(): Promise<void> {
  await runUpkeep(world.env);
}

function storedKeys(): string[] {
  return [...world.env.MEDIA.objects.keys()];
}

describe("after every account has the post", () => {
  it("deletes the file but keeps the thumbnail and the networks' links", async () => {
    const video = await uploadVideo();

    const detail = await post([ana, bo], [video]);

    expect(detail.post.status).toBe("published");
    expect(detail.post.mediaDeletedAt).not.toBeNull();
    expect(storedKeys()).toEqual([`thumbnails/${video.id}.webp`]);
    expect(detail.media[0]).toMatchObject({ id: video.id, url: null, deletedAt: expect.any(Number), thumbnailUrl: expect.any(String) });
    expect(detail.deliveries.every((d) => d.url?.startsWith("https://www.youtube.com/watch?v="))).toBe(true);
    expect(detail.events.map((e) => e.type)).toContain("media_deleted");
  });
});

describe("when some account failed", () => {
  it("keeps the file for a retry, then deletes it after 30 days and says retrying is no longer possible", async () => {
    refuseSecondUpload();
    const video = await uploadVideo();
    const detail = await post([ana, bo], [video]);
    const failed = detail.deliveries.find((d) => d.status === "failed")!;

    vi.setSystemTime(Date.now() + 29 * DAY_MS);
    await runCron();
    const kept = await world.readPost(detail.post.id);
    vi.setSystemTime(Date.now() + 2 * DAY_MS);
    await runCron();
    // Sign-ins last 30 days too.
    await world.signInAgain();
    const gone = await world.readPost(detail.post.id);

    expect(kept.post.status).toBe("partial");
    expect(kept.media[0]?.url).not.toBeNull();
    expect(gone.media[0]?.url).toBeNull();
    expect(storedKeys()).toEqual([`thumbnails/${video.id}.webp`]);
    expect(gone.deliveries.find((d) => d.id === failed.id)?.retryBlock).toBe("media_deleted");
  });
});

describe("drafts, scheduled posts and stray uploads", () => {
  it("keeps media of drafts and scheduled posts however long they wait", async () => {
    const [forDraft, forLater] = [await uploadVideo(), await uploadVideo()];
    await post([ana], [forDraft], { kind: "draft" });
    await post([ana], [forLater], { kind: "at", at: Date.now() + 60 * DAY_MS });

    vi.setSystemTime(Date.now() + 40 * DAY_MS);
    await runCron();

    expect(storedKeys()).toHaveLength(4);
  });

  it("deletes an upload never attached to a post after 24 hours", async () => {
    await uploadVideo();

    vi.setSystemTime(Date.now() + 23 * HOUR_MS);
    await runCron();
    const before = storedKeys().length;
    vi.setSystemTime(Date.now() + 2 * HOUR_MS);
    await runCron();

    expect(before).toBe(2);
    expect(storedKeys()).toEqual([]);
  });

  it("deletes the files and thumbnails of a deleted post", async () => {
    const video = await uploadVideo();
    const draft = await post([ana], [video], { kind: "draft" });

    await world.call("DELETE", `/api/posts/${draft.post.id}`);

    expect(storedKeys()).toEqual([]);
  });
});

describe("duplicating a post", () => {
  it("makes a text-only draft once the media is gone", async () => {
    const video = await uploadVideo();
    const original = await post([ana], [video]);

    const withMedia = await world.call<ApiError>("POST", `/api/posts/${original.post.id}/duplicate`, { shouldCopyMedia: true });
    const textOnly = await world.call<PostDetail>("POST", `/api/posts/${original.post.id}/duplicate`, { shouldCopyMedia: false });

    expect(withMedia.status).toBe(409);
    expect(withMedia.body.error.code).toBe("media_deleted");
    expect(textOnly.body.post).toMatchObject({ status: "draft", text: "Rye is back", mediaIds: [] });
    expect(textOnly.body.deliveries.map((d) => d.accountId)).toEqual([ana.id]);
  });

  it("copies files that still exist, so each post owns its own", async () => {
    const video = await uploadVideo();
    const original = await post([ana], [video], { kind: "draft" });

    const { body: copy } = await world.call<PostDetail>("POST", `/api/posts/${original.post.id}/duplicate`, { shouldCopyMedia: true });

    expect(copy.media).toHaveLength(1);
    expect(copy.media[0]?.id).not.toBe(video.id);
    expect(copy.media[0]).toMatchObject({ filename: "rye.mp4", sizeBytes: 4096, thumbnailUrl: expect.any(String) });
    expect(storedKeys()).toHaveLength(4);
  });
});
