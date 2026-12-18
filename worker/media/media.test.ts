// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// Uploading media, serving it by signed link, thumbnails, and posting it to Bluesky (spec, seam 1).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AccountSummary, ApiError, Page, PostDetail, PostSummary, Settings } from "../../shared/api";
import type { Media } from "../../shared/domain";
import worker from "../index";
import { createFakeContext } from "../testing/fake-env";
import { createPostingHarness, type PostingHarness } from "../testing/posting-harness";
import { ORIGIN } from "../testing/sign-in";

let world: PostingHarness;
let ana: AccountSummary;

beforeEach(async () => {
  world = await createPostingHarness();
  ana = await world.connectBluesky("ana.bsky.social");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Bytes of a given size, all 7s. */
function createBytes(size: number): Uint8Array {
  return new Uint8Array(size).fill(7);
}

async function upload(type: string, size = 2048, extraHeaders: Record<string, string> = {}) {
  return world.call<Media | ApiError>("POST", "/api/media", createBytes(size), {
    "content-type": type,
    "content-length": String(size),
    "x-filename": encodeURIComponent("loaf photo.jpg"),
    ...extraHeaders,
  });
}

async function uploadMedia(type: string, size = 2048, extraHeaders: Record<string, string> = {}): Promise<Media> {
  const { status, body } = await upload(type, size, extraHeaders);
  expect(status).toBe(200);
  return body as Media;
}

/** Fetches a URL from the Worker as a stranger would: no cookie. */
async function fetchAsStranger(url: string, headers: Record<string, string> = {}): Promise<Response> {
  return worker.fetch(new Request(url, { headers }), world.env, createFakeContext());
}

describe("the media storage limit", () => {
  const GB = 1024 ** 3;

  /** A stored file of this size, as if uploaded earlier; `deletedAt` marks its file as already deleted. */
  async function seedStoredMedia(sizeBytes: number, deletedAt: number | null = null): Promise<void> {
    await world.env.DB.prepare(
      "INSERT INTO media (id, r2_key, filename, type, size_bytes, created_at, deleted_at) VALUES ('med_seed', 'media/med_seed/a.mp4', 'a.mp4', 'video/mp4', ?, ?, ?)",
    )
      .bind(sizeBytes, Date.now(), deletedAt)
      .run();
  }

  it("refuses an upload that would go past the default 1 GB, before storing anything", async () => {
    await seedStoredMedia(GB - 1000);
    const objectsBefore = world.env.MEDIA.objects.size;

    const { status, body } = await upload("image/jpeg", 2048);

    expect(status).toBe(400);
    expect((body as ApiError).error.message).toContain("storage is full");
    expect((body as ApiError).error.message).toContain("MEDIA_STORAGE_LIMIT_GB");
    expect(world.env.MEDIA.objects.size).toBe(objectsBefore);
  });

  it("accepts it once MEDIA_STORAGE_LIMIT_GB raises the limit", async () => {
    await seedStoredMedia(GB - 1000);
    world.env.MEDIA_STORAGE_LIMIT_GB = "2";

    expect((await upload("image/jpeg", 2048)).status).toBe(200);
  });

  it("doesn't count files that were already deleted", async () => {
    await seedStoredMedia(GB - 1000, Date.now());

    expect((await upload("image/jpeg", 2048)).status).toBe(200);
  });

  it("shows how much is used and the limit in Settings", async () => {
    await uploadMedia("image/jpeg", 2048);
    world.env.MEDIA_STORAGE_LIMIT_GB = "0.5";

    const settings = (await world.call<Settings>("GET", "/api/settings")).body;

    expect(settings.mediaStorage).toEqual({ usedBytes: 2048, limitBytes: GB / 2 });
  });
});

describe("uploading", () => {
  it("stores a safe file and describes it, with the facts the browser read", async () => {
    const media = await uploadMedia("image/jpeg", 2048, { "x-width": "1080", "x-height": "1350" });

    expect(media).toMatchObject({
      filename: "loaf photo.jpg",
      type: "image/jpeg",
      kind: "image",
      sizeBytes: 2048,
      width: 1080,
      height: 1350,
      postId: null,
      thumbnailUrl: null,
    });
    expect(media.url).toMatch(new RegExp(`^${ORIGIN}/media/${media.id}\\?`));
    expect(world.env.MEDIA.objects.size).toBe(1);
  });

  it("refuses types that could carry active content, and stores nothing", async () => {
    for (const type of ["text/html", "image/svg+xml", "application/pdf"]) {
      const { status, body } = await upload(type);

      expect(status).toBe(400);
      expect((body as ApiError).error).toMatchObject({ code: "validation", message: expect.stringContaining("JPEG, PNG, GIF, WebP, MP4, MOV or WebM") });
    }
    expect(world.env.MEDIA.objects.size).toBe(0);
  });

  it("refuses files over 100 MB before reading them", async () => {
    const { status, body } = await upload("video/mp4", 16, { "content-length": String(100 * 1024 * 1024 + 1) });

    expect(status).toBe(400);
    expect((body as ApiError).error.message).toContain("100 MB");
    expect(world.env.MEDIA.objects.size).toBe(0);
  });
});

describe("signed links", () => {
  it("serves the file to anyone holding the link, as the type it was stored as, never sniffed", async () => {
    const media = await uploadMedia("image/png", 4096);

    const response = await fetchAsStranger(media.url!);

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect((await response.arrayBuffer()).byteLength).toBe(4096);
  });

  it("serves byte ranges, as Meta's fetchers ask for", async () => {
    const media = await uploadMedia("video/mp4", 4096);

    const response = await fetchAsStranger(media.url!, { range: "bytes=100-199" });

    expect(response.status).toBe(206);
    expect(response.headers.get("content-range")).toBe("bytes 100-199/4096");
    expect((await response.arrayBuffer()).byteLength).toBe(100);
  });

  it("refuses a link that was changed or has expired", async () => {
    const media = await uploadMedia("image/jpeg");
    const url = new URL(media.url!);
    const tampered = new URL(url);
    tampered.searchParams.set("exp", String(Number(url.searchParams.get("exp")) + 1));

    const forged = await fetchAsStranger(tampered.toString());
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 2 * 86_400_000);
    const expired = await fetchAsStranger(url.toString());

    expect(forged.status).toBe(403);
    expect(expired.status).toBe(403);
  });
});

describe("thumbnails", () => {
  it("keeps a small WebP thumbnail the browser made", async () => {
    const media = await uploadMedia("video/mp4");

    const { status, body } = await world.call<Media>("PUT", `/api/media/${media.id}/thumbnail`, createBytes(3000), { "content-type": "image/webp" });
    const thumbnail = await fetchAsStranger(body.thumbnailUrl!);

    expect(status).toBe(200);
    expect(thumbnail.headers.get("content-type")).toBe("image/webp");
    expect((await thumbnail.arrayBuffer()).byteLength).toBe(3000);
  });

  it("refuses an oversized thumbnail from its declared length, and one for a file already deleted", async () => {
    const media = await uploadMedia("image/jpeg");
    const tooLarge = await world.call<ApiError>("PUT", `/api/media/${media.id}/thumbnail`, createBytes(10), { "content-type": "image/webp", "content-length": String(50 * 1024 * 1024) });
    const { body: post } = await world.call<PostDetail>("POST", "/api/posts", { text: "hi", accountIds: [ana.id], mediaIds: [media.id], schedule: { kind: "now" } });
    await world.env.DELIVERY.runAlarms();

    const late = await world.call<ApiError>("PUT", `/api/media/${media.id}/thumbnail`, createBytes(100), { "content-type": "image/webp" });

    expect(tooLarge.status).toBe(400);
    expect((await world.readPost(post.post.id)).media[0]?.deletedAt).not.toBeNull();
    expect(late.body.error.code).toBe("media_deleted");
  });

  it("refuses a thumbnail that isn't a small WebP", async () => {
    const media = await uploadMedia("image/jpeg");

    const png = await world.call<ApiError>("PUT", `/api/media/${media.id}/thumbnail`, createBytes(100), { "content-type": "image/png" });
    const large = await world.call<ApiError>("PUT", `/api/media/${media.id}/thumbnail`, createBytes(64 * 1024 + 1), { "content-type": "image/webp" });

    expect(png.status).toBe(400);
    expect(large.status).toBe(400);
  });
});

describe("posting media to Bluesky", () => {
  it("publishes a post with two images and lists them with the post", async () => {
    const photos = [await uploadMedia("image/jpeg"), await uploadMedia("image/png")];
    await world.call("PUT", `/api/media/${photos[0]!.id}/thumbnail`, createBytes(500), { "content-type": "image/webp" });

    const { body: created } = await world.call<PostDetail>("POST", "/api/posts", {
      text: "",
      accountIds: [ana.id],
      mediaIds: photos.map((m) => m.id),
      schedule: { kind: "now" },
    });
    await world.env.DELIVERY.runAlarms();
    const detail = await world.readPost(created.post.id);
    const list = (await world.call<Page<PostSummary>>("GET", "/api/posts")).body;

    expect(detail.post.status).toBe("published");
    expect(world.bluesky.posts[0]?.embed).toMatchObject({ $type: "app.bsky.embed.images", images: [expect.anything(), expect.anything()] });
    expect(detail.media.map((m) => [m.id, m.postId])).toEqual(photos.map((m) => [m.id, created.post.id]));
    expect(list.items[0]?.thumbnailUrls).toHaveLength(1);
  });

  it("publishes a video through Bluesky's video service", async () => {
    const video = await uploadMedia("video/mp4", 8192, { "x-duration-ms": "30000" });

    const { body: created } = await world.call<PostDetail>("POST", "/api/posts", {
      text: "Shaping rye",
      accountIds: [ana.id],
      mediaIds: [video.id],
      schedule: { kind: "now" },
    });
    await world.env.DELIVERY.runAlarms();

    expect((await world.readPost(created.post.id)).post.status).toBe("published");
    expect(world.bluesky.posts[0]?.embed).toMatchObject({ $type: "app.bsky.embed.video" });
  });

  it("checks media against Bluesky's limits before accepting the post", async () => {
    const images = await Promise.all([1, 2, 3, 4, 5].map(() => uploadMedia("image/jpeg")));
    const video = await uploadMedia("video/mp4");
    const longVideo = await uploadMedia("video/mp4", 2048, { "x-duration-ms": String(4 * 60_000) });
    const post = (mediaIds: string[]) => world.call<ApiError>("POST", "/api/posts", { text: "hi", accountIds: [ana.id], mediaIds, schedule: { kind: "now" } });

    const tooMany = await post(images.map((m) => m.id));
    const mixed = await post([images[0]!.id, video.id]);
    const tooLong = await post([longVideo.id]);
    const unknown = await post(["med_nope"]);

    expect(tooMany.body.error).toMatchObject({ code: "validation", field: "mediaIds", message: expect.stringContaining("4 images") });
    expect(mixed.body.error).toMatchObject({ code: "validation", field: "mediaIds" });
    expect(tooLong.body.error).toMatchObject({ code: "validation", field: "mediaIds", message: expect.stringContaining("3 minutes") });
    expect(unknown.body.error).toMatchObject({ code: "validation", field: "mediaIds" });
  });

  it("lists pages of posts carrying more files than one D1 query may bind", async () => {
    for (let postNumber = 0; postNumber < 6; postNumber++) {
      const files = await Promise.all(Array.from({ length: 20 }, () => uploadMedia("image/jpeg", 16)));
      await world.call("POST", "/api/posts", { text: `draft ${postNumber}`, accountIds: [ana.id], mediaIds: files.map((m) => m.id), schedule: { kind: "draft" } });
    }

    const { status, body } = await world.call<Page<PostSummary>>("GET", "/api/posts");

    expect(status).toBe(200);
    expect(body.items).toHaveLength(6);
  });

  it("fails the Delivery rather than post without a file that went missing", async () => {
    const photo = await uploadMedia("image/jpeg");
    const { body: created } = await world.call<PostDetail>("POST", "/api/posts", { text: "With a loaf", accountIds: [ana.id], mediaIds: [photo.id], schedule: { kind: "now" } });
    // As if the stray-upload sweep removed it between the check and the save.
    await world.env.DB.prepare("DELETE FROM media WHERE id = ?").bind(photo.id).run();

    await world.env.DELIVERY.runAlarms();

    expect((await world.readPost(created.post.id)).post.status).toBe("failed");
    expect(world.bluesky.posts).toEqual([]);
  });

  it("won't attach one upload to two posts", async () => {
    const photo = await uploadMedia("image/jpeg");
    await world.call("POST", "/api/posts", { text: "first", accountIds: [ana.id], mediaIds: [photo.id], schedule: { kind: "draft" } });

    const second = await world.call<ApiError>("POST", "/api/posts", {
      text: "second",
      accountIds: [ana.id],
      mediaIds: [photo.id],
      schedule: { kind: "draft" },
    });

    expect(second.body.error).toMatchObject({ code: "validation", field: "mediaIds" });
  });
});
