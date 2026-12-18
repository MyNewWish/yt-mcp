// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// Activity entries for dashboard actions, through the Worker (spec "Actions recorded").
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChannelSummary, ActivityEntry, Page, PostDetail } from "../../shared/api";
import type { Connection, Media } from "../../shared/domain";
import { YOUTUBE_START_UPLOAD } from "../testing/fake-youtube";
import { createPostingHarness, type PostingHarness } from "../testing/posting-harness";

const YOUTUBE_APP = { clientId: "123-abc.apps.googleusercontent.com", clientSecret: "GOCSPX-secret", publishingStatus: "In production" };

let world: PostingHarness;
let ana: ChannelSummary;
let ben: ChannelSummary;

beforeEach(async () => {
  world = await createPostingHarness();
  [ana, ben] = (await world.connectYouTube()) as [ChannelSummary, ChannelSummary];
});
afterEach(() => vi.unstubAllGlobals());

async function readActivity(): Promise<ActivityEntry[]> {
  return (await world.call<Page<ActivityEntry>>("GET", "/api/activity")).body.items;
}

/** Runs `act` and returns the entries it added, newest first. */
async function recordedBy(act: () => Promise<unknown>): Promise<ActivityEntry[]> {
  const before = new Set((await readActivity()).map((e) => e.id));
  await act();
  return (await readActivity()).filter((e) => !before.has(e.id));
}

async function createDraft(): Promise<PostDetail> {
  return (await world.postVideo([ana], { schedule: { kind: "draft" } })).body;
}

/** A Post whose one Delivery YouTube refused for good. */
async function createFailedPost(): Promise<PostDetail> {
  world.network.on(YOUTUBE_START_UPLOAD, () => Response.json({ error: { code: 400, message: "Invalid video", errors: [{ reason: "invalidVideoMetadata", message: "Invalid video" }] } }, { status: 400 }));
  const { body } = await world.postVideo([ana]);
  await world.env.DELIVERY.runAlarms({ until: Date.now() + 60_000 });
  world.network.on(YOUTUBE_START_UPLOAD, world.youtube.routes[YOUTUBE_START_UPLOAD]!);
  return world.readPost(body.post.id);
}

async function uploadImage(): Promise<Media> {
  const bytes = new Uint8Array(2048).fill(7);
  return (await world.call<Media>("POST", "/api/media", bytes, { "content-type": "image/jpeg", "content-length": "2048", "x-filename": "loaf.jpg" })).body;
}

/** Starts connecting with Google's sign-in now showing one new channel; returns the callback path it sends the browser back to. */
async function startConnectingNewChannel(): Promise<string> {
  world.youtube.channels = [{ id: "UC_seed", snippet: { title: "Seed Loaf", customUrl: "@seedloaf", thumbnails: {} } }];
  const { body } = await world.call<{ redirectUrl: string }>("POST", "/api/connectors/youtube/connect", {});
  return `/oauth/youtube/callback?code=c&state=${new URL(body.redirectUrl).searchParams.get("state")}`;
}

/** One state-changing dashboard route: `setup` prepares, `act` calls the route and returns the one entry it should record. */
interface RecordedRoute {
  route: string;
  setup(): Promise<unknown>;
  act(prepared: unknown): Promise<Partial<ActivityEntry>>;
}

function recorded<S>(route: string, setup: () => Promise<S>, act: (prepared: S) => Promise<Partial<ActivityEntry>>): RecordedRoute {
  return { route, setup, act: act as (prepared: unknown) => Promise<Partial<ActivityEntry>> };
}

const nothing = async () => undefined;

/**
 * Every state-changing dashboard route, each driven through the Worker. A new state-changing route
 * must be added here. Those that record nothing (spec "Not recorded"): POST /api/settings/test-email,
 * PUT /api/media/:mediaId/thumbnail, POST /api/notifications/mark-read and POST /api/budgets/check.
 * POST /api/connectors/:connectorId/connect only starts YouTube's sign-in, so it records nothing either;
 * the callback records the connect.
 */
const RECORDED_ROUTES: RecordedRoute[] = [
  recorded("POST /api/posts", () => world.uploadVideo(), async (video) => {
    const at = Date.now() + 3_600_000;
    const { body } = await world.postVideo([ana], { mediaIds: [video.id], schedule: { kind: "at", at } });
    return { action: "post_create", target: { kind: "post", id: body.post.id, label: null }, detail: { mode: "at", scheduledAt: at, channelIds: [ana.id] } };
  }),
  recorded("PATCH /api/posts/:postId", createDraft, async (draft) => {
    const at = Date.now() + 7_200_000;
    await world.call("PATCH", `/api/posts/${draft.post.id}`, { text: "Rye is back, with seeds", schedule: { kind: "at", at } });
    return { action: "post_update", target: { kind: "post", id: draft.post.id, label: null }, detail: { mode: "at", scheduledAt: at } };
  }),
  recorded("DELETE /api/posts/:postId", createDraft, async (draft) => {
    await world.call("DELETE", `/api/posts/${draft.post.id}`);
    return { action: "post_delete", target: { kind: "post", id: draft.post.id, label: null } };
  }),
  recorded("POST /api/posts/:postId/retry", createFailedPost, async (failed) => {
    await world.call("POST", `/api/posts/${failed.post.id}/retry`, {});
    return { action: "post_retry", target: { kind: "post", id: failed.post.id, label: null }, detail: { deliveryIds: failed.deliveries.map((d) => d.id) } };
  }),
  recorded("POST /api/posts/:postId/duplicate", createDraft, async (draft) => {
    const { body } = await world.call<PostDetail>("POST", `/api/posts/${draft.post.id}/duplicate`, {});
    return { action: "post_duplicate", target: { kind: "post", id: body.post.id, label: null }, detail: { fromPostId: draft.post.id } };
  }),
  recorded("PATCH /api/channels/:channelId", nothing, async () => {
    await world.call("PATCH", `/api/channels/${ana.id}`, { label: "Ana's bakery" });
    return { action: "channel_update", target: { kind: "channel", id: ana.id, label: "Ana's bakery" } };
  }),
  recorded("DELETE /api/connections/:connectionId", nothing, async () => {
    const [connection] = (await world.call<Connection[]>("GET", "/api/connections")).body;
    await world.call("DELETE", `/api/connections/${connection!.id}`);
    return {
      action: "connection_remove",
      target: { kind: "connection", id: connection!.id, label: "YouTube sign-in" },
      detail: { connectorId: "youtube", removedChannelIds: [ana.id, ben.id] },
    };
  }),
  recorded("GET /oauth/:connectorId/callback", startConnectingNewChannel, async (callbackPath) => {
    await world.call("GET", callbackPath);
    const seed = (await world.call<ChannelSummary[]>("GET", "/api/channels")).body.find((a) => a.label === "seedloaf")!;
    return { action: "channel_connect", target: { kind: "channel", id: seed.id, label: seed.label }, detail: { connectorId: "youtube" } };
  }),
  recorded("PUT /api/connectors/:connectorId/app", nothing, async () => {
    await world.call("PUT", "/api/connectors/youtube/app", { values: YOUTUBE_APP });
    return { action: "connector_app_save", target: { kind: "connector_app", id: "youtube", label: "YouTube" }, detail: null };
  }),
  recorded("DELETE /api/connectors/:connectorId/app", nothing, async () => {
    await world.call("DELETE", "/api/connectors/youtube/app");
    return { action: "connector_app_remove", target: { kind: "connector_app", id: "youtube", label: "YouTube" }, detail: null };
  }),
  recorded("PATCH /api/settings", nothing, async () => {
    await world.call("PATCH", "/api/settings", { timezone: "Europe/Lisbon" });
    return { action: "settings_update", target: { kind: "settings", id: null, label: null }, detail: { settings: ["timezone"] } };
  }),
  recorded("POST /api/media", nothing, async () => {
    const media = await uploadImage();
    return { action: "media_upload", target: { kind: "media", id: media.id, label: null }, detail: { type: "image/jpeg", sizeBytes: 2048 } };
  }),
];

describe("dashboard actions", () => {
  it.each(RECORDED_ROUTES.map((r) => [r.route, r] as const))("%s records exactly one entry", async (_route, { setup, act }) => {
    const prepared = await setup();
    let expected: Partial<ActivityEntry> = {};
    const entries = await recordedBy(async () => {
      expected = await act(prepared);
    });

    expect(entries).toEqual([expect.objectContaining({ ...expected, via: "dashboard", clientId: null, clientName: null, outcome: "ok", failure: null })]);
  });

  it("records nothing when connecting through a network's sign-in starts, only when it completes", async () => {
    const entries = await recordedBy(() => world.call("POST", "/api/connectors/youtube/connect", {}));

    expect(entries).toEqual([]);
  });

  it("never puts a Connector App's values in its entry", async () => {
    const entries = await recordedBy(() => world.call("PUT", "/api/connectors/youtube/app", { values: YOUTUBE_APP }));

    expect(entries).toHaveLength(1);
    expect(JSON.stringify(entries)).not.toContain(YOUTUBE_APP.clientId);
    expect(JSON.stringify(entries)).not.toContain(YOUTUBE_APP.clientSecret);
  });

  it("records nothing when a request is refused before anything changed", async () => {
    const entries = await recordedBy(async () => {
      await world.call("PATCH", `/api/channels/${ana.id}`, { label: "" });
      await world.call("PATCH", "/api/settings", { timezone: "Mars/Olympus" });
      await world.call("POST", "/api/posts", { text: "", channelIds: [], schedule: { kind: "now" } });
      await world.call("DELETE", "/api/posts/post_missing");
    });

    expect(entries).toEqual([]);
  });

  it("says when an entry's Post, Channel or Connection no longer exists, so the page doesn't link to it", async () => {
    const kept = await createDraft();
    const deleted = await createDraft();
    await world.call("DELETE", `/api/posts/${deleted.post.id}`);
    const [connection] = (await world.call<Connection[]>("GET", "/api/connections")).body;
    await world.call("DELETE", `/api/connections/${connection!.id}`);

    const entries = await readActivity();
    const isDeleted = (kind: string, id: string) => entries.filter((e) => e.target?.kind === kind && e.target.id === id).map((e) => e.isTargetDeleted);

    expect(isDeleted("post", kept.post.id)).toEqual([false]);
    expect(isDeleted("post", deleted.post.id)).toEqual([true, true]);
    expect(isDeleted("channel", ana.id)).toContain(true);
    expect(isDeleted("channel", ana.id).every(Boolean)).toBe(true);
    expect(isDeleted("connection", connection!.id)).toEqual([true]);
  });

  it("records a Post published now with every Channel it went to", async () => {
    const video = await world.uploadVideo();

    const entries = await recordedBy(() => world.postVideo([ana, ben], { mediaIds: [video.id] }));

    expect(entries).toEqual([expect.objectContaining({ action: "post_create", detail: { mode: "now", channelIds: [ana.id, ben.id] } })]);
  });
});
