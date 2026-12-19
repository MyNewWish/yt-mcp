// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// Uploading media, serving it by signed link, thumbnails, and posting a video to YouTube (spec, seam 1).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChannelSummary, ApiError, Page, PostSummary } from "../../shared/api";
import type { Media } from "../../shared/domain";
import { fetchApp, listMediaFiles } from "../testing/fake-env";
import { createPostingHarness, type PostingHarness } from "../testing/posting-harness";
import { ORIGIN } from "../testing/api-client";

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
  return fetchApp(new Request(url, { headers }), world.env);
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
      thumbnailUrl: null,
    });
    expect(media.url).toMatch(new RegExp(`^${ORIGIN}/media/${media.id}\\?`));
    expect(listMediaFiles(world.env)).toHaveLength(1);
  });

  it("refuses types that could carry active content, and stores nothing", async () => {
    for (const type of ["text/html", "image/svg+xml", "application/pdf"]) {
      const { status, body } = await upload(type);

      expect(status).toBe(400);
      expect((body as ApiError).error).toMatchObject({ code: "validation", message: expect.stringContaining("JPEG, PNG, GIF, WebP, MP4, MOV or WebM") });
    }
    expect(listMediaFiles(world.env)).toHaveLength(0);
  });

  it("accepts a video over Cloudflare's 100 MB request cap, since yt-mcp runs locally", async () => {
    const size = 150 * 1024 * 1024;

    const media = await uploadMedia("video/mp4", size);

    expect(media).toMatchObject({ kind: "video", sizeBytes: size });
    expect(listMediaFiles(world.env)).toHaveLength(1);
  });

  it("refuses files larger than YouTube takes before reading them", async () => {
    const { status, body } = await upload("video/mp4", 16, { "content-length": String(256 * 1024 ** 3 + 1) });

    expect(status).toBe(400);
    expect((body as ApiError).error.message).toContain("256 GB");
    expect(listMediaFiles(world.env)).toHaveLength(0);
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

  it.each(["bytes=5000-5100", "bytes=200-100", "bytes=-0", "bytes=4096-"])("answers a range the file can't satisfy (%s) with 416", async (range) => {
    const media = await uploadMedia("video/mp4", 4096);

    const response = await fetchAsStranger(media.url!, { range });

    expect(response.status).toBe(416);
    expect(response.headers.get("content-range")).toBe("bytes */4096");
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
    const { post } = await world.postVideo(ana, { mediaId: media.id });
    await world.env.UPLOADS.run();

    const late = await world.call<ApiError>("PUT", `/api/media/${media.id}/thumbnail`, createBytes(100), { "content-type": "image/webp" });

    expect(tooLarge.status).toBe(400);
    expect((await world.readPost(post.id)).media[0]?.deletedAt).not.toBeNull();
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
  it("publishes a video and lists the post", async () => {
    const video = await uploadMedia("video/mp4", 8192, { "x-duration-ms": "30000" });

    const { post } = await world.postVideo(ana, { mediaId: video.id });
    await world.env.UPLOADS.run();
    const detail = await world.readPost(post.id);
    const list = (await world.call<Page<PostSummary>>("GET", "/api/posts")).body;

    expect(detail.post).toMatchObject({ status: "done", mediaId: video.id });
    expect(world.youtube.videos).toHaveLength(1);
    expect(world.youtube.videos[0]?.metadata.snippet).toMatchObject({ title: "Rye day" });
    expect(detail.media.map((m) => m.id)).toEqual([video.id]);
    expect(list.items.map((p) => [p.id, p.title, p.channelLabel])).toEqual([[post.id, "Rye day", ana.label]]);
  });

  it("checks media against YouTube's rules before accepting the post", async () => {
    const image = await uploadMedia("image/jpeg");
    const post = (mediaId: string) => world.callTool("post_media", { mediaId, channelId: ana.id, fields: { title: "Rye day" } });

    const imageOnly = await post(image.id);
    const unknown = await post("med_nope");

    expect(imageOnly.isError).toBe(true);
    expect(unknown).toMatchObject({ isError: true, value: expect.stringContaining("No such media") });
    expect(world.youtube.videos).toEqual([]);
  });

  it("fails the Post rather than upload without a file that went missing", async () => {
    const video = await uploadMedia("video/mp4");
    const { post } = await world.postVideo(ana, { mediaId: video.id });
    // As if the unposted-media sweep removed it between the check and the save.
    await world.env.DB.prepare("DELETE FROM media WHERE id = ?").bind(video.id).run();

    await world.env.UPLOADS.run();

    expect((await world.readPost(post.id)).post.status).toBe("failed");
    expect(world.youtube.videos).toEqual([]);
  });
});
