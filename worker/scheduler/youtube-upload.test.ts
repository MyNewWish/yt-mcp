// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// YouTube through the app (seam 1): channels from one sign-in, the Testing login deadline, the
// Channel's defaults, the upload and the custom thumbnail.
import { dirname } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChannelSummary, ConnectorSummary, PostDetail } from "../../shared/api";
import type { Media, Notification } from "../../shared/domain";
import { prepareDataFolder } from "../node/node-app";
import { createDashboardCaller } from "../testing/api-client";
import { createFakeEnv, listMediaFiles } from "../testing/fake-env";
import { createFakeYouTube, YOUTUBE_INSERT, YOUTUBE_PROCESSING_CHECK, YOUTUBE_SET_THUMBNAIL } from "../testing/fake-youtube";
import { createPostingHarness, type PostingHarness } from "../testing/posting-harness";
import { runUpkeep } from "../testing/run-upkeep";

let world: PostingHarness;
let channels: ChannelSummary[];
let channel: ChannelSummary;
let video: Media;
let thumbnail: Media;
const fakeYouTube = createFakeYouTube();

async function upload(type: string, filename: string, sizeBytes: number): Promise<Media> {
  return (await world.call<Media>("POST", "/api/media", new Uint8Array(sizeBytes), { "content-type": type, "content-length": String(sizeBytes), "x-filename": filename })).body;
}

/** Makes these fields mandatory on the Channel, with these defaults for the rest. */
async function setFieldSettings(mandatory: string[], defaults: Record<string, unknown> = {}): Promise<void> {
  expect((await world.call("PATCH", `/api/channels/${channel.id}`, { fieldSettings: { mandatory, defaults } })).status).toBe(200);
}

beforeEach(async () => {
  world = await createPostingHarness();
  fakeYouTube.reset();
  fakeYouTube.processingCheckCount = 0;
  for (const [route, handler] of Object.entries(fakeYouTube.routes)) world.network.on(route, handler);
  await world.call("PUT", "/api/connectors/youtube/app", { values: { clientId: "123-abc.apps.googleusercontent.com", clientSecret: "GOCSPX-secret" } });
  const { body } = await world.call<{ redirectUrl: string }>("POST", "/api/connectors/youtube/connect", {});
  await world.call("GET", `/oauth/youtube/callback?code=c&state=${new URL(body.redirectUrl).searchParams.get("state")}`);
  channels = (await world.call<ChannelSummary[]>("GET", "/api/channels")).body;
  channel = channels[0]!;
  video = await upload("video/mp4", "rye.mp4", 4096);
  thumbnail = await upload("image/png", "cover.png", 2048);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("connects every channel, asks Google for offline access, and warns the Testing login lasts 7 days", async () => {
  const { body } = await world.call<{ redirectUrl: string }>("POST", "/api/connectors/youtube/connect", {});
  const authorize = new URL(body.redirectUrl);

  expect(authorize.searchParams.get("access_type")).toBe("offline");
  expect(authorize.searchParams.get("code_challenge_method")).toBe("S256");
  expect(channels.map((c) => [c.label, c.displayName]).sort()).toEqual([
    ["crumbshots", "Crumb Shots"],
    ["ryeandco", "Rye & Co."],
  ]);
  expect(channels.map((c) => c.reconnectInDays)).toEqual([7, 7]);
});

it("warns once per sign-in a day before a Testing login dies, not as soon as it's made", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const listWarnings = async () => {
    await runUpkeep(world.env);
    return (await world.call<{ items: Notification[] }>("GET", "/api/notifications")).body.items.filter((n) => n.kind === "login_expiring");
  };

  const early = await listWarnings();
  vi.setSystemTime(Date.now() + 6.5 * 86_400_000);
  const late = await listWarnings();
  vi.useRealTimers();

  expect(early).toEqual([]);
  // One sign-in, one login: one warning naming both its channels.
  expect(late).toHaveLength(1);
  expect(late[0]?.message).toMatch(/(ryeandco, crumbshots|crumbshots, ryeandco) stops working in 1 day/);
});

it("needs a title before posting, and offers the thumbnail as an image field", async () => {
  const refused = await world.callTool("post_media", { mediaId: video.id, channelId: channel.id, fields: {} });
  const connectors = (await world.call<ConnectorSummary[]>("GET", "/api/connectors")).body;

  expect(refused).toEqual({ isError: true, value: expect.stringContaining("missing title") });
  expect(connectors.find((p) => p.id === "youtube")?.optionsSchema.properties).toHaveProperty(["thumbnailMediaId", "x-media"], "image");
});

it("refuses a thumbnail that isn't an image", async () => {
  await setFieldSettings(["title", "thumbnailMediaId"]);

  const refused = await world.callTool("post_media", { mediaId: video.id, channelId: channel.id, fields: { title: "Rye day", thumbnailMediaId: video.id } });

  expect(refused).toEqual({ isError: true, value: expect.stringContaining("thumbnailMediaId") });
  expect(fakeYouTube.videos).toEqual([]);
});

it("uploads the video with the fields the agent sent and the Channel's defaults for the rest", async () => {
  await setFieldSettings(["title"], { description: "Baked in Leeds.", tags: "rye, sourdough", privacy: "unlisted", isMadeForKids: true, categoryId: "26" });

  await world.postVideo(channel, { mediaId: video.id, fields: { title: "Rye day" } });
  await world.env.UPLOADS.run();

  expect(fakeYouTube.videos.map((v) => [v.metadata, v.sizeBytes])).toEqual([
    [
      {
        snippet: { title: "Rye day", description: "Baked in Leeds.", tags: ["rye", "sourdough"], categoryId: "26" },
        status: { privacyStatus: "unlisted", selfDeclaredMadeForKids: true, containsSyntheticMedia: true },
      },
      4096,
    ],
  ]);
});

it("declares altered or synthetic content as the Channel's default says", async () => {
  await setFieldSettings(["title"], { hasSyntheticMedia: false });

  await world.postVideo(channel, { mediaId: video.id, fields: { title: "Rye day" } });
  await world.env.UPLOADS.run();

  expect(fakeYouTube.videos[0]?.metadata).toMatchObject({ status: { containsSyntheticMedia: false } });
});

it("declares altered or synthetic content for a Channel whose Field settings predate the field", async () => {
  const before = { mandatory: ["title"], defaults: { privacy: "public", isMadeForKids: false } };
  await world.env.DB.prepare("UPDATE channels SET field_settings = ? WHERE id = ?").bind(JSON.stringify(before), channel.id).run();

  await world.postVideo(channel, { mediaId: video.id, fields: { title: "Rye day" } });
  await world.env.UPLOADS.run();

  expect(fakeYouTube.videos[0]?.metadata).toMatchObject({ status: { containsSyntheticMedia: true } });
});

describe("the custom thumbnail", () => {
  const CHECK_MS = 30_000;
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
    await setFieldSettings(["title", "thumbnailMediaId"]);
  });
  const postWithThumbnail = async (title = "Rye day") => (await world.postVideo(channel, { mediaId: video.id, fields: { title, thumbnailMediaId: thumbnail.id } })).post.id;
  /** Waits until the Post has its YouTube link, while its upload job is still going. */
  const waitForVideoLink = (postId: string) => vi.waitFor(async () => expect((await world.readPost(postId)).post.videoId).not.toBeNull());
  const doneEvent = async (postId: string) => (await world.readPost(postId)).events.find((e) => e.type === "done");
  const countRequests = (route: string) => world.network.requests.filter((r) => `${r.method} ${r.url.origin}${r.url.pathname}` === route).length;

  it("is set once YouTube has processed the video, checking every 30 seconds, then the files are deleted", async () => {
    fakeYouTube.processingCheckCount = 2;

    const postId = await postWithThumbnail();
    const run = world.env.UPLOADS.run();
    await waitForVideoLink(postId);
    await vi.advanceTimersByTimeAsync(2 * CHECK_MS);
    const whileProcessing = [...fakeYouTube.thumbnails];
    await vi.advanceTimersByTimeAsync(CHECK_MS);
    await run;
    const detail = await world.readPost(postId);

    expect(whileProcessing).toEqual([]);
    expect(countRequests(YOUTUBE_PROCESSING_CHECK)).toBe(3);
    expect(fakeYouTube.thumbnails).toEqual([{ videoId: detail.post.videoId, sizeBytes: 2048 }]);
    expect(detail.post.status).toBe("done");
    expect(detail.events.find((e) => e.type === "done")?.message).not.toMatch(/thumbnail/);
    expect(detail.media.every((m) => m.deletedAt !== null)).toBe(true);
    expect(listMediaFiles(world.env)).toEqual([]);
  });

  it("doesn't hold an upload place while it waits: two other Posts upload meanwhile", async () => {
    fakeYouTube.processingCheckCount = 5;

    const postId = await postWithThumbnail();
    await world.postVideo(channel, { fields: { title: "second", thumbnailMediaId: thumbnail.id } });
    await world.postVideo(channel, { fields: { title: "third", thumbnailMediaId: thumbnail.id } });
    const run = world.env.UPLOADS.run();
    await waitForVideoLink(postId);
    await vi.waitFor(() => expect(fakeYouTube.videos).toHaveLength(3));
    const thumbnailsMeanwhile = fakeYouTube.thumbnails.length;
    await vi.advanceTimersByTimeAsync(10 * CHECK_MS);
    await run;

    expect(thumbnailsMeanwhile).toBe(0);
    expect(fakeYouTube.thumbnails).toHaveLength(3);
  });

  it("renews a login that comes due during the wait before setting the thumbnail", async () => {
    // The login lasts an hour: it isn't due at the upload, and is past due 10 minutes of checks later.
    vi.setSystemTime(Date.now() + 50 * 60_000);
    fakeYouTube.processingCheckCount = 20;

    const postId = await postWithThumbnail();
    const run = world.env.UPLOADS.run();
    await waitForVideoLink(postId);
    // One check at a time: the renewal's real async work would otherwise outrun the fake clock.
    for (let check = 1; check <= 21; check++) {
      await vi.advanceTimersByTimeAsync(CHECK_MS);
      await vi.waitFor(() => expect(countRequests(YOUTUBE_PROCESSING_CHECK)).toBe(check));
    }
    await run;
    const authorizationOf = (route: string) => world.network.requests.filter((r) => `${r.method} ${r.url.origin}${r.url.pathname}` === route).map((r) => r.headers.get("authorization"));

    expect(authorizationOf(YOUTUBE_INSERT)).toEqual([expect.stringContaining("ya29.first")]);
    expect(authorizationOf(YOUTUBE_SET_THUMBNAIL)).toEqual([expect.stringContaining("ya29.renewed")]);
    expect(fakeYouTube.thumbnails).toHaveLength(1);
    expect((await doneEvent(postId))?.message).not.toMatch(/thumbnail/);
  });

  it("leaves the Post done with a note when YouTube refuses it", async () => {
    world.network.on(YOUTUBE_SET_THUMBNAIL, () => Response.json({ error: { code: 403, message: "The channel can't set custom thumbnails.", errors: [{ reason: "forbidden" }] } }, { status: 403 }));

    const postId = await postWithThumbnail();
    const run = world.env.UPLOADS.run();
    await waitForVideoLink(postId);
    await vi.advanceTimersByTimeAsync(CHECK_MS);
    await run;
    const { post } = await world.readPost(postId);

    expect(post).toMatchObject({ status: "done", error: null, videoId: fakeYouTube.videos[0]!.id });
    expect((await doneEvent(postId))?.message).toMatch(/thumbnail wasn't set.*can't set custom thumbnails/);
    expect(countRequests(YOUTUBE_SET_THUMBNAIL)).toBe(1);
    expect(listMediaFiles(world.env)).toEqual([]);
  });

  it("gives up after 30 minutes of processing, leaving the Post done with a note", async () => {
    fakeYouTube.processingCheckCount = 1000;

    const postId = await postWithThumbnail();
    const run = world.env.UPLOADS.run();
    await waitForVideoLink(postId);
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    await run;

    expect((await world.readPost(postId)).post.status).toBe("done");
    expect((await doneEvent(postId))?.message).toMatch(/thumbnail wasn't set.*30 minutes/);
    expect(countRequests(YOUTUBE_PROCESSING_CHECK)).toBe(60);
    expect(fakeYouTube.thumbnails).toEqual([]);
  });

  it("leaves the Post done with a note when a restart cuts the wait short", async () => {
    const postId = await postWithThumbnail();
    void world.env.UPLOADS.run();
    await waitForVideoLink(postId);

    const restarted = createFakeEnv(dirname(world.env.MEDIA.dir));
    await prepareDataFolder(restarted, "http://localhost:8787");
    const { post, events } = (await createDashboardCaller(restarted)<PostDetail>("GET", `/api/posts/${postId}`)).body;

    expect(post).toMatchObject({ status: "done", error: null, videoId: fakeYouTube.videos[0]!.id });
    expect(events.find((e) => e.type === "done")?.message).toMatch(/thumbnail wasn't set.*restart/);
    expect(fakeYouTube.thumbnails).toEqual([]);
    expect(listMediaFiles(restarted)).toEqual([]);
  });
});
