// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// Rate-limit Budgets: postponing instead of failing (spec "Scheduling, retries and budgets", seam 1).
// YouTube's Budgets are per App and reset at midnight Pacific; the tests shrink the daily uploads to 2.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChannelSummary, PostDetail } from "../../shared/api";
import type { BudgetCheck } from "../../shared/domain";
import { youtubeConnector } from "../connectors/youtube/youtube";
import { YOUTUBE_START_UPLOAD } from "../testing/fake-youtube";
import { createPostingHarness, type PostingHarness } from "../testing/posting-harness";

const MINUTE_MS = 60_000;
/** Thursday 17 December 2026, 10:00 UTC: 02:00 in California. */
const START_AT = Date.UTC(2026, 11, 17, 10, 0);
/** The next midnight Pacific: 17 December is winter time in California, UTC−8. */
const NEXT_RESET_AT = Date.UTC(2026, 11, 18, 8);

let world: PostingHarness;
let rye: ChannelSummary;
let crumb: ChannelSummary;
const declaredLimits = youtubeConnector.rateLimits;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(START_AT);
  youtubeConnector.rateLimits = declaredLimits.map((limit) => (limit.action === "upload" ? { ...limit, limit: 2 } : limit));
  world = await createPostingHarness();
  [rye, crumb] = (await world.connectYouTube()) as [ChannelSummary, ChannelSummary];
});
afterEach(() => {
  youtubeConnector.rateLimits = declaredLimits;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function publishNow(title: string, channel = rye): Promise<PostDetail> {
  const { body } = await world.postVideo([channel], { title });
  // YouTube uploads in Steps: start the session, then send the video.
  await advanceTo(Date.now() + 30_000);
  return world.readPost(body.post.id);
}

async function advanceTo(at: number): Promise<void> {
  await world.env.DELIVERY.runAlarms({ until: at, setClock: (time) => vi.setSystemTime(Math.max(time, Date.now())) });
  vi.setSystemTime(at);
}

async function listChannels(): Promise<ChannelSummary[]> {
  return (await world.call<ChannelSummary[]>("GET", "/api/channels")).body;
}

const listTitles = () => world.youtube.videos.map((v) => v.metadata.snippet.title);

describe("YouTube's daily upload limit", () => {
  it("postpones a post over the limit, says why, and publishes it after midnight Pacific; waiting isn't an attempt", async () => {
    await publishNow("one");
    vi.setSystemTime(START_AT + 5 * MINUTE_MS);
    await publishNow("two");
    vi.setSystemTime(START_AT + 10 * MINUTE_MS);

    const third = await publishNow("three");
    await advanceTo(NEXT_RESET_AT - MINUTE_MS);
    const stillWaiting = world.youtube.videos.length;
    await advanceTo(NEXT_RESET_AT + MINUTE_MS);
    const done = await world.readPost(third.post.id);

    expect(third.deliveries[0]).toMatchObject({ status: "postponed", attemptCount: 0, runAt: NEXT_RESET_AT });
    expect(third.deliveries[0]?.postponedReason).toMatch(/YouTube.*limit/);
    expect(third.events.map((e) => e.type)).toContain("postponed");
    expect(stillWaiting).toBe(2);
    expect(done.deliveries[0]).toMatchObject({ status: "published", attemptCount: 1 });
    expect(listTitles()).toEqual(["one", "two", "three"]);
  });

  it("gives back the allowance of an attempt that failed", async () => {
    let shouldRefuse = true;
    const startUpload = world.youtube.routes[YOUTUBE_START_UPLOAD]!;
    world.network.on(YOUTUBE_START_UPLOAD, (request) =>
      shouldRefuse ? Response.json({ error: { code: 400, message: "The video title is invalid.", errors: [{ reason: "invalidTitle" }] } }, { status: 400 }) : startUpload(request),
    );
    await publishNow("refused");
    await publishNow("also refused");
    shouldRefuse = false;

    const accepted = await publishNow("accepted");

    expect(accepted.post.status).toBe("published");
  });

  it("counts every channel against the one App allowance", async () => {
    await publishNow("one");
    await publishNow("two");

    const fromCrumb = await publishNow("hello", crumb);

    expect(fromCrumb.deliveries[0]).toMatchObject({ status: "postponed", runAt: NEXT_RESET_AT });
  });

  it("shows the App's remaining allowance on each channel", async () => {
    await publishNow("one");

    const channels = await listChannels();

    for (const channel of [rye, crumb]) {
      expect(channels.find((a) => a.id === channel.id)?.budgets).toContainEqual(
        expect.objectContaining({ connectorId: "youtube", action: "upload", limit: 2, usedCount: 1, remainingCount: 1, resetAt: NEXT_RESET_AT, source: "declared" }),
      );
    }
  });

  it("tells the composer the uploads are used up, and when they come back", async () => {
    await publishNow("one");
    await publishNow("two");

    const { body } = await world.call<BudgetCheck[]>("POST", "/api/budgets/check", { channelIds: [rye.id, crumb.id], at: Date.now() });

    // The check weighs a "post" action, which YouTube doesn't spend, so isWithinBudget stays true; the upload status shows the wait.
    expect(body.map((check) => [check.channelId, check.statuses.find((s) => s.action === "upload")])).toEqual([
      [rye.id, expect.objectContaining({ remainingCount: 0, resetAt: NEXT_RESET_AT })],
      [crumb.id, expect.objectContaining({ remainingCount: 0, resetAt: NEXT_RESET_AT })],
    ]);
  });

  it("knows Pacific midnight moves with daylight saving", async () => {
    vi.setSystemTime(Date.UTC(2026, 6, 1, 10));
    await publishNow("one");
    await publishNow("two");

    const next = await publishNow("next");

    // 1 July is summer time in California: UTC−7.
    expect(next.deliveries[0]?.runAt).toBe(Date.UTC(2026, 6, 2, 7));
  });
});
