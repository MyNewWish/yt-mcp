// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// YouTube through the Worker (seam 1): channels from one sign-in, the required title, the custom
// thumbnail as an attached file, the Testing login deadline, and posting.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ChannelSummary, ApiError, PostDetail, ConnectorSummary } from "../../shared/api";
import type { Media, Notification } from "../../shared/domain";
import { createFakeYouTube } from "../testing/fake-youtube";
import { createPostingHarness, type PostingHarness } from "../testing/posting-harness";
import { runUpkeep } from "../testing/run-upkeep";

let world: PostingHarness;
let channels: ChannelSummary[];
let video: Media;
let thumbnail: Media;
const fakeYouTube = createFakeYouTube();

async function upload(type: string, filename: string, sizeBytes: number): Promise<Media> {
  return (await world.call<Media>("POST", "/api/media", new Uint8Array(sizeBytes), { "content-type": type, "content-length": String(sizeBytes), "x-filename": filename })).body;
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
  video = await upload("video/mp4", "rye.mp4", 4096);
  thumbnail = await upload("image/jpeg", "cover.jpg", 2048);
});
afterEach(() => vi.unstubAllGlobals());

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

it("needs a title before posting", async () => {
  const refused = await world.call<ApiError>("POST", "/api/posts", { text: "Rye", mediaIds: [video.id], channelIds: [channels[0]!.id], schedule: { kind: "now" } });
  const connectors = (await world.call<ConnectorSummary[]>("GET", "/api/connectors")).body;

  expect(refused.body.error).toMatchObject({ field: "optionsByConnector.youtube.title", message: "YouTube: Give the YouTube video a title." });
  expect(connectors.find((p) => p.id === "youtube")?.optionsSchema.properties).toHaveProperty(["thumbnailMediaId", "x-media"], "image");
});

it("refuses a thumbnail that isn't an image", async () => {
  const refused = await world.call<ApiError>("POST", "/api/posts", {
    text: "Rye",
    mediaIds: [video.id],
    channelIds: [channels[0]!.id],
    optionsByConnector: { youtube: { title: "Rye day", thumbnailMediaId: video.id } },
    schedule: { kind: "now" },
  });

  expect(refused.status).toBe(400);
  expect(refused.body.error.field).toBe("optionsByConnector.youtube.thumbnailMediaId");
});

it("uploads to each chosen channel with the custom thumbnail, then deletes the files", async () => {
  const { body } = await world.call<PostDetail>("POST", "/api/posts", {
    text: "How we shape rye",
    mediaIds: [video.id],
    channelIds: channels.map((c) => c.id),
    optionsByConnector: { youtube: { title: "Rye day", privacy: "unlisted", thumbnailMediaId: thumbnail.id } },
    schedule: { kind: "now" },
  });

  await world.env.DELIVERY.runAlarms();
  const detail = await world.readPost(body.post.id);

  expect(detail.deliveries.map((d) => d.status)).toEqual(["published", "published"]);
  expect(fakeYouTube.videos.map((v) => v.metadata.status.privacyStatus)).toEqual(["unlisted", "unlisted"]);
  expect(fakeYouTube.thumbnails.map((t) => t.sizeBytes)).toEqual([2048, 2048]);
  expect(detail.media.every((m) => m.deletedAt !== null)).toBe(true);
  expect(await world.env.MEDIA.get(`media/${thumbnail.id}`)).toBeNull();
});

it("doesn't copy the thumbnail choice into a duplicate", async () => {
  const { body } = await world.call<PostDetail>("POST", "/api/posts", {
    text: "Rye",
    mediaIds: [video.id],
    channelIds: [channels[0]!.id],
    optionsByConnector: { youtube: { title: "Rye day", thumbnailMediaId: thumbnail.id } },
    schedule: { kind: "draft" },
  });

  const copy = await world.call<PostDetail>("POST", `/api/posts/${body.post.id}/duplicate`, { shouldCopyMedia: true });

  expect(copy.status).toBe(200);
  expect(copy.body.post.optionsByConnector.youtube).toMatchObject({ title: "Rye day" });
  expect(copy.body.post.optionsByConnector.youtube).not.toHaveProperty("thumbnailMediaId");
});
