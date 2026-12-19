// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// YouTube through the Worker (seam 1): channels from one sign-in, the Testing login deadline, the
// Channel's defaults, the chunked resumable upload and how it resumes, and the custom thumbnail.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ChannelSummary, ConnectorSummary } from "../../shared/api";
import type { Media, Notification } from "../../shared/domain";
import { listMediaFiles } from "../testing/fake-env";
import { createFakeYouTube, YOUTUBE_SET_THUMBNAIL, YOUTUBE_UPLOAD } from "../testing/fake-youtube";
import { createPostingHarness, type PostingHarness } from "../testing/posting-harness";
import { runUpkeep } from "../testing/run-upkeep";
import { PostObject } from "./post-object";

const MB = 1024 * 1024;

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

/** The first byte of each chunk sent to YouTube, in order. */
const listChunkStarts = () =>
  world.network.requests
    .filter((r) => `${r.method} ${r.url.origin}${r.url.pathname}` === YOUTUBE_UPLOAD && !r.headers.get("content-range")?.startsWith("bytes */"))
    .map((r) => Number(/bytes (\d+)-/.exec(r.headers.get("content-range") ?? "")?.[1]));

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
  expect(fakeYouTube.sessions.size).toBe(0);
});

it("fills the fields the agent wasn't asked for from the Channel's defaults", async () => {
  await setFieldSettings(["title"], { description: "Baked in Leeds.", tags: "rye, sourdough", privacy: "unlisted" });

  await world.postVideo(channel, { mediaId: video.id, fields: { title: "Rye day" } });
  await world.env.POST.runAlarms();

  expect(fakeYouTube.videos.map((v) => v.metadata)).toEqual([
    {
      snippet: expect.objectContaining({ title: "Rye day", description: "Baked in Leeds.", tags: ["rye", "sourdough"] }),
      status: expect.objectContaining({ privacyStatus: "unlisted" }),
    },
  ]);
});

it("uploads with the custom thumbnail, then deletes the files", async () => {
  await setFieldSettings(["title", "thumbnailMediaId"]);

  const created = await world.postVideo(channel, { mediaId: video.id, fields: { title: "Rye day", thumbnailMediaId: thumbnail.id } });
  await world.env.POST.runAlarms();
  const detail = await world.readPost(created.post.id);

  expect(detail.post.status).toBe("done");
  expect(fakeYouTube.thumbnails).toEqual([{ videoId: detail.post.videoId, sizeBytes: 2048 }]);
  expect(detail.media.map((m) => m.id).sort()).toEqual([video.id, thumbnail.id].sort());
  expect(detail.media.every((m) => m.deletedAt !== null)).toBe(true);
  expect(listMediaFiles(world.env)).toEqual([]);
});

it("leaves the Post done when YouTube refuses the thumbnail", async () => {
  await setFieldSettings(["title", "thumbnailMediaId"]);
  world.network.on(YOUTUBE_SET_THUMBNAIL, () => Response.json({ error: { code: 403, message: "The channel can't set custom thumbnails.", errors: [{ reason: "forbidden" }] } }, { status: 403 }));

  const created = await world.postVideo(channel, { mediaId: video.id, fields: { title: "Rye day", thumbnailMediaId: thumbnail.id } });
  await world.env.POST.runAlarms();
  const { post } = await world.readPost(created.post.id);

  expect(post).toMatchObject({ status: "done", error: null, videoId: fakeYouTube.videos[0]!.id });
  expect(world.network.requests.filter((r) => `${r.method} ${r.url.origin}${r.url.pathname}` === YOUTUBE_SET_THUMBNAIL)).toHaveLength(1);
});

it("sends a large video in 8 MB chunks through one resumable session", async () => {
  const large = await upload("video/mp4", "long.mp4", 20 * MB);

  await world.postVideo(channel, { mediaId: large.id });
  await world.env.POST.runAlarms();

  expect(world.countUploadStarts()).toBe(1);
  expect(world.network.requests.find((r) => r.method === "POST" && r.url.pathname.endsWith("/videos"))?.url.searchParams.get("uploadType")).toBe("resumable");
  expect(listChunkStarts()).toEqual([0, 8 * MB, 16 * MB]);
  expect(fakeYouTube.videos).toHaveLength(1);
});

it("resumes from the byte YouTube reports after a dropped chunk, sending nothing twice", async () => {
  const large = await upload("video/mp4", "long.mp4", 20 * MB);
  const send = fakeYouTube.routes[YOUTUBE_UPLOAD]!;
  let chunkCount = 0;
  world.network.on(YOUTUBE_UPLOAD, async (request) => {
    const answer = await send(request);
    // The second chunk arrives, but the answer is lost.
    const isChunk = !request.headers.get("content-range")?.startsWith("bytes */");
    return isChunk && ++chunkCount === 2 ? new Response("bad gateway", { status: 502 }) : answer;
  });

  const created = await world.postVideo(channel, { mediaId: large.id });
  await world.env.POST.runAlarms();

  expect(listChunkStarts()).toEqual([0, 8 * MB, 16 * MB]);
  expect(world.countUploadStarts()).toBe(1);
  expect(fakeYouTube.videos).toHaveLength(1);
  expect((await world.readPost(created.post.id)).post.status).toBe("done");
});

it("resumes an upload interrupted midway after its Durable Object restarts", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const large = await upload("video/mp4", "long.mp4", 40 * MB);
  const created = await world.postVideo(channel, { mediaId: large.id });
  const setClock = (at: number) => vi.setSystemTime(Math.max(at, Date.now()));

  // Step 1 starts the session, Step 2 sends the first 32 MB; then the object goes away.
  await world.env.POST.runAlarms({ until: Date.now() + 1500, setClock });
  const sentBefore = listChunkStarts();
  const state = world.env.POST.states.get(created.post.id)!;
  world.env.POST.objects.set(created.post.id, new PostObject(state as unknown as DurableObjectState, world.env));
  await world.env.POST.runAlarms({ setClock });

  expect(sentBefore).toEqual([0, 8 * MB, 16 * MB, 24 * MB]);
  expect(listChunkStarts()).toEqual([0, 8 * MB, 16 * MB, 24 * MB, 32 * MB]);
  expect(world.countUploadStarts()).toBe(1);
  expect(fakeYouTube.videos).toHaveLength(1);
  expect((await world.readPost(created.post.id)).post.status).toBe("done");
});

it("goes on from where the upload stopped when the owner presses Try again", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const large = await upload("video/mp4", "long.mp4", 20 * MB);
  const send = fakeYouTube.routes[YOUTUBE_UPLOAD]!;
  let isLinkDown = false;
  world.network.on(YOUTUBE_UPLOAD, async (request) => {
    const isChunk = !request.headers.get("content-range")?.startsWith("bytes */");
    // After the first chunk the link drops for good: every later chunk is lost.
    if (isChunk && isLinkDown) return new Response("bad gateway", { status: 502 });
    const answer = await send(request);
    if (isChunk) isLinkDown = true;
    return answer;
  });
  const created = await world.postVideo(channel, { mediaId: large.id });
  const setClock = (at: number) => vi.setSystemTime(Math.max(at, Date.now()));
  await world.env.POST.runAlarms({ setClock });
  const failed = await world.readPost(created.post.id);

  isLinkDown = false;
  world.network.on(YOUTUBE_UPLOAD, send);
  const sentBefore = listChunkStarts().length;
  await world.call("POST", `/api/posts/${created.post.id}/retry`);
  await world.env.POST.runAlarms({ setClock });

  expect(failed.post.status).toBe("failed");
  expect(listChunkStarts().slice(sentBefore)).not.toContain(0);
  expect(world.countUploadStarts()).toBe(1);
  expect((await world.readPost(created.post.id)).post.status).toBe("done");
});
