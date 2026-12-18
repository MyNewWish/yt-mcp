// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// When media is deleted, what stays behind, and posting again without it (spec "Media lifecycle", seam 1).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AccountSummary, ApiError, PostDetail } from "../../shared/api";
import type { Media } from "../../shared/domain";
import worker from "../index";
import { answerBluesky } from "../testing/fake-bluesky";
import { createPostingHarness, type PostingHarness } from "../testing/posting-harness";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

let world: PostingHarness;
let ana: AccountSummary;
let bo: AccountSummary;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  world = await createPostingHarness();
  ana = await world.connectBluesky("ana.bsky.social");
  bo = await world.connectBluesky("bo.bsky.social");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function uploadPhoto(): Promise<Media> {
  const bytes = new Uint8Array(1024).fill(7);
  const { body: media } = await world.call<Media>("POST", "/api/media", bytes, { "content-type": "image/jpeg", "content-length": "1024", "x-filename": "loaf.jpg" });
  const { body } = await world.call<Media>("PUT", `/api/media/${media.id}/thumbnail`, new Uint8Array(200), { "content-type": "image/webp" });
  return body;
}

async function post(accounts: AccountSummary[], media: Media[], schedule: object = { kind: "now" }): Promise<PostDetail> {
  const { body } = await world.call<PostDetail>("POST", "/api/posts", { text: "Rye is back", accountIds: accounts.map((a) => a.id), mediaIds: media.map((m) => m.id), schedule });
  if ((schedule as { kind: string }).kind === "now") await world.env.DELIVERY.runAlarms();
  return world.readPost(body.post.id);
}

/** Makes Bluesky refuse every post to Bo's account. */
function refusePostsToBo() {
  const bluesky = answerBluesky(world.network, {
    onCreate: async (request) => {
      const body = (await request.clone().json()) as { repo: string };
      if (body.repo === "did:plc:bo") return Response.json({ error: "InvalidRequest", message: "Record is invalid" }, { status: 400 });
      return bluesky.create(request);
    },
  });
}

async function runCron(): Promise<void> {
  await worker.scheduled({ cron: "*/15 * * * *", scheduledTime: Date.now() } as unknown as ScheduledController, world.env);
}

function storedKeys(): string[] {
  return [...world.env.MEDIA.objects.keys()];
}

describe("after every account has the post", () => {
  it("deletes the file but keeps the thumbnail and the networks' links", async () => {
    const photo = await uploadPhoto();

    const detail = await post([ana, bo], [photo]);

    expect(detail.post.status).toBe("published");
    expect(detail.post.mediaDeletedAt).not.toBeNull();
    expect(storedKeys()).toEqual([`thumbnails/${photo.id}.webp`]);
    expect(detail.media[0]).toMatchObject({ id: photo.id, url: null, deletedAt: expect.any(Number), thumbnailUrl: expect.any(String) });
    expect(detail.deliveries.every((d) => d.url?.startsWith("https://bsky.app/"))).toBe(true);
    expect(detail.events.map((e) => e.type)).toContain("media_deleted");
  });
});

describe("when some account failed", () => {
  it("keeps the file for a retry, then deletes it after 30 days and says retrying is no longer possible", async () => {
    refusePostsToBo();
    const photo = await uploadPhoto();
    const detail = await post([ana, bo], [photo]);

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
    expect(storedKeys()).toEqual([`thumbnails/${photo.id}.webp`]);
    expect(gone.deliveries.find((d) => d.accountId === bo.id)?.retryBlock).toBe("media_deleted");
  });
});

describe("drafts, scheduled posts and stray uploads", () => {
  it("keeps media of drafts and scheduled posts however long they wait", async () => {
    const [forDraft, forLater] = [await uploadPhoto(), await uploadPhoto()];
    await post([ana], [forDraft], { kind: "draft" });
    await post([ana], [forLater], { kind: "at", at: Date.now() + 60 * DAY_MS });

    vi.setSystemTime(Date.now() + 40 * DAY_MS);
    await runCron();

    expect(storedKeys()).toHaveLength(4);
  });

  it("deletes an upload never attached to a post after 24 hours", async () => {
    await uploadPhoto();

    vi.setSystemTime(Date.now() + 23 * HOUR_MS);
    await runCron();
    const before = storedKeys().length;
    vi.setSystemTime(Date.now() + 2 * HOUR_MS);
    await runCron();

    expect(before).toBe(2);
    expect(storedKeys()).toEqual([]);
  });

  it("deletes the files and thumbnails of a deleted post", async () => {
    const photo = await uploadPhoto();
    const draft = await post([ana], [photo], { kind: "draft" });

    await world.call("DELETE", `/api/posts/${draft.post.id}`);

    expect(storedKeys()).toEqual([]);
  });
});

describe("duplicating a post", () => {
  it("makes a text-only draft once the media is gone", async () => {
    const photo = await uploadPhoto();
    const original = await post([ana], [photo]);

    const withMedia = await world.call<ApiError>("POST", `/api/posts/${original.post.id}/duplicate`, { shouldCopyMedia: true });
    const textOnly = await world.call<PostDetail>("POST", `/api/posts/${original.post.id}/duplicate`, { shouldCopyMedia: false });

    expect(withMedia.status).toBe(409);
    expect(withMedia.body.error.code).toBe("media_deleted");
    expect(textOnly.body.post).toMatchObject({ status: "draft", text: "Rye is back", mediaIds: [] });
    expect(textOnly.body.deliveries.map((d) => d.accountId)).toEqual([ana.id]);
  });

  it("copies files that still exist, so each post owns its own", async () => {
    const photo = await uploadPhoto();
    const original = await post([ana], [photo], { kind: "draft" });

    const { body: copy } = await world.call<PostDetail>("POST", `/api/posts/${original.post.id}/duplicate`, { shouldCopyMedia: true });

    expect(copy.media).toHaveLength(1);
    expect(copy.media[0]?.id).not.toBe(photo.id);
    expect(copy.media[0]).toMatchObject({ filename: "loaf.jpg", sizeBytes: 1024, thumbnailUrl: expect.any(String) });
    expect(storedKeys()).toHaveLength(4);
  });
});
