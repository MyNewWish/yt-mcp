// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// Uploading media, serving it by signed link, thumbnails, and posting a video to YouTube (spec, seam 1).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChannelSummary, ApiError, Page, PostDetail, PostSummary, Settings } from "../../shared/api";
import type { Media } from "../../shared/domain";
import worker from "../index";
import { createFakeContext } from "../testing/fake-env";
import { createPostingHarness, type PostingHarness } from "../testing/posting-harness";
import { ORIGIN } from "../testing/api-client";

const YOUTUBE_OPTIONS = { youtube: { title: "Rye day" } };

let world: PostingHarness;
let ana: ChannelSummary;

beforeEach(async () => {
  world = await createPostingHarness();
  ana = (await world.connectYouTube())[0]!;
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

  it("accepts a video over Cloudflare's 100 MB request cap, since yt-mcp runs locally", async () => {
    const size = 150 * 1024 * 1024;

    const media = await uploadMedia("video/mp4", size);

    expect(media).toMatchObject({ kind: "video", sizeBytes: size });
    expect(world.env.MEDIA.objects.size).toBe(1);
  });

  it("refuses files larger than YouTube takes before reading them", async () => {
    const { status, body } = await upload("video/mp4", 16, { "content-length": String(256 * 1024 ** 3 + 1) });

    expect(status).toBe(400);
    expect((body as ApiError).error.message).toContain("256 GB");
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
    const media = await uploadMedia("video/mp4");
    const tooLarge = await world.call<ApiError>("PUT", `/api/media/${media.id}/thumbnail`, createBytes(10), { "content-type": "image/webp", "content-length": String(50 * 1024 * 1024) });
    const { body: post } = await world.call<PostDetail>("POST", "/api/posts", { text: "hi", channelIds: [ana.id], mediaIds: [media.id], optionsByConnector: YOUTUBE_OPTIONS, schedule: { kind: "now" } });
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

describe("posting a video to YouTube", () => {
  it("publishes a video and lists it, with its thumbnail, with the post", async () => {
    const video = await uploadMedia("video/mp4", 8192, { "x-duration-ms": "30000" });
    await world.call("PUT", `/api/media/${video.id}/thumbnail`, createBytes(500), { "content-type": "image/webp" });

    const { body: created } = await world.call<PostDetail>("POST", "/api/posts", {
      text: "",
      channelIds: [ana.id],
      mediaIds: [video.id],
      optionsByConnector: YOUTUBE_OPTIONS,
      schedule: { kind: "now" },
    });
    await world.env.DELIVERY.runAlarms();
    const detail = await world.readPost(created.post.id);
    const list = (await world.call<Page<PostSummary>>("GET", "/api/posts")).body;

    expect(detail.post.status).toBe("published");
    expect(world.youtube.videos).toHaveLength(1);
    expect(world.youtube.videos[0]?.metadata.snippet).toMatchObject({ title: "Rye day" });
    expect(detail.media.map((m) => [m.id, m.postId])).toEqual([[video.id, created.post.id]]);
    expect(list.items[0]?.thumbnailUrls).toHaveLength(1);
  });

  it("checks media against YouTube's rules before accepting the post", async () => {
    const image = await uploadMedia("image/jpeg");
    const videos = [await uploadMedia("video/mp4"), await uploadMedia("video/mp4")];
    const post = (mediaIds: string[]) =>
      world.call<ApiError>("POST", "/api/posts", { text: "hi", channelIds: [ana.id], mediaIds, optionsByConnector: YOUTUBE_OPTIONS, schedule: { kind: "now" } });

    const tooMany = await post(videos.map((m) => m.id));
    const mixed = await post([image.id, videos[0]!.id]);
    const imageOnly = await post([image.id]);
    const unknown = await post(["med_nope"]);

    expect(tooMany.body.error).toMatchObject({ code: "validation", field: "mediaIds" });
    expect(mixed.body.error).toMatchObject({ code: "validation", field: "mediaIds" });
    expect(imageOnly.body.error).toMatchObject({ code: "validation" });
    expect(unknown.body.error).toMatchObject({ code: "validation", field: "mediaIds" });
  });

  it("lists pages of posts carrying more files than one D1 query may bind", async () => {
    for (let postNumber = 0; postNumber < 6; postNumber++) {
      const files = await Promise.all(Array.from({ length: 20 }, () => uploadMedia("video/mp4", 16)));
      await world.call("POST", "/api/posts", { text: `draft ${postNumber}`, channelIds: [ana.id], mediaIds: files.map((m) => m.id), schedule: { kind: "draft" } });
    }

    const { status, body } = await world.call<Page<PostSummary>>("GET", "/api/posts");

    expect(status).toBe(200);
    expect(body.items).toHaveLength(6);
  });

  it("fails the Delivery rather than post without a file that went missing", async () => {
    const video = await uploadMedia("video/mp4");
    const { body: created } = await world.call<PostDetail>("POST", "/api/posts", {
      text: "With a loaf",
      channelIds: [ana.id],
      mediaIds: [video.id],
      optionsByConnector: YOUTUBE_OPTIONS,
      schedule: { kind: "now" },
    });
    // As if the stray-upload sweep removed it between the check and the save.
    await world.env.DB.prepare("DELETE FROM media WHERE id = ?").bind(video.id).run();

    await world.env.DELIVERY.runAlarms();

    expect((await world.readPost(created.post.id)).post.status).toBe("failed");
    expect(world.youtube.videos).toEqual([]);
  });

  it("won't attach one upload to two posts", async () => {
    const video = await uploadMedia("video/mp4");
    await world.call("POST", "/api/posts", { text: "first", channelIds: [ana.id], mediaIds: [video.id], schedule: { kind: "draft" } });

    const second = await world.call<ApiError>("POST", "/api/posts", {
      text: "second",
      channelIds: [ana.id],
      mediaIds: [video.id],
      schedule: { kind: "draft" },
    });

    expect(second.body.error).toMatchObject({ code: "validation", field: "mediaIds" });
  });
});
