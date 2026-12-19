// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// A failed upload fails its Post, with no automatic retry; Try again; and the notifications (seam 1).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChannelSummary, ApiError, Bootstrap, Page, PostDetail } from "../../shared/api";
import type { Notification } from "../../shared/domain";
import { YOUTUBE_INSERT } from "../testing/fake-youtube";
import { createPostingHarness, type PostingHarness } from "../testing/posting-harness";

const MINUTE_MS = 60_000;

let world: PostingHarness;
let rye: ChannelSummary;
/** What YouTube answers to each upload, in order; once used up, it accepts. */
let answers: ("busy" | "refuse" | "logged_out")[];

const googleError = (status: number, reason: string, message: string) => Response.json({ error: { code: status, message, errors: [{ reason, message }] } }, { status });

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  world = await createPostingHarness();
  [rye] = (await world.connectYouTube()) as [ChannelSummary];
  answers = [];
  const startUpload = world.youtube.routes[YOUTUBE_INSERT]!;
  world.network.on(YOUTUBE_INSERT, async (request) => {
    const answer = answers.shift();
    if (answer === "busy") return googleError(503, "backendError", "Backend Error");
    if (answer === "refuse") return googleError(400, "invalidTitle", "The video title is invalid.");
    if (answer === "logged_out") return googleError(401, "authError", "Invalid Credentials");
    return startUpload(request);
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function publishNow(): Promise<PostDetail> {
  return world.postVideo(rye, { fields: { title: "Rye is back" } });
}

/** Runs every queued upload, then moves the clock to `at`. */
async function advanceTo(at: number): Promise<void> {
  await world.env.UPLOADS.run();
  vi.setSystemTime(at);
}

async function listNotifications(): Promise<Notification[]> {
  return (await world.call<Page<Notification>>("GET", "/api/notifications")).body.items;
}

async function readUnreadCount(): Promise<number> {
  return (await world.call<Bootstrap>("GET", "/api/bootstrap")).body.unreadNotificationCount;
}

describe("a failed upload", () => {
  it("fails the Post with YouTube's reason, tells the user, and never retries by itself", async () => {
    answers = ["busy"];
    const created = await publishNow();

    await advanceTo(Date.now() + 60 * MINUTE_MS);
    await world.env.UPLOADS.run();
    const detail = await world.readPost(created.post.id);

    expect(world.countUploads()).toBe(1);
    expect(detail.post).toMatchObject({ status: "failed", attemptCount: 1, error: { message: expect.stringContaining("Backend Error"), isRetryable: true } });
    expect(await listNotifications()).toEqual([expect.objectContaining({ kind: "post_failed", postId: created.post.id, readAt: null })]);
    expect(await readUnreadCount()).toBe(1);
  });

  it("fails refused content the same way", async () => {
    answers = ["refuse"];
    const created = await publishNow();

    await advanceTo(Date.now() + 60 * MINUTE_MS);

    expect(world.countUploads()).toBe(1);
    expect((await world.readPost(created.post.id)).post).toMatchObject({ status: "failed", error: { message: expect.stringContaining("title is invalid"), isRetryable: false } });
    expect(await listNotifications()).toHaveLength(1);
  });
});

describe("the Retry button", () => {
  async function failForGood(): Promise<PostDetail> {
    answers = ["refuse"];
    const created = await publishNow();
    await advanceTo(Date.now() + MINUTE_MS);
    return world.readPost(created.post.id);
  }

  it("makes exactly one attempt, with no automatic retries or new notification after it fails", async () => {
    const failed = await failForGood();
    answers = ["busy", "busy"];

    const retried = await world.call<PostDetail>("POST", `/api/posts/${failed.post.id}/retry`, {});
    const again = await world.call<ApiError>("POST", `/api/posts/${failed.post.id}/retry`, {});
    await advanceTo(Date.now() + 60 * MINUTE_MS);
    const detail = await world.readPost(failed.post.id);

    expect(retried.status).toBe(200);
    expect(again.status).toBe(409);
    expect(world.countUploads()).toBe(2);
    expect(detail.post).toMatchObject({ status: "failed", attemptCount: 2 });
    expect(detail.events.map((e) => e.type)).toContain("manual_retry");
    expect(await listNotifications()).toHaveLength(1);
  });

  it("uploads the whole video again when the retry succeeds", async () => {
    const failed = await failForGood();

    await world.call("POST", `/api/posts/${failed.post.id}/retry`, {});
    await advanceTo(Date.now() + MINUTE_MS);

    expect((await world.readPost(failed.post.id)).post).toMatchObject({ status: "done", attemptCount: 2 });
    expect(world.countUploads()).toBe(2);
    expect(world.youtube.videos.map((v) => v.sizeBytes)).toEqual([4096]);
  });


  it("refuses until a dead login is reconnected", async () => {
    const failed = await failForGood();
    world.env.DB.rows("UPDATE connections SET status = 'needs_reconnect'");

    const refused = await world.call<ApiError>("POST", `/api/posts/${failed.post.id}/retry`, {});

    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe("needs_reconnect");
    expect(world.countUploads()).toBe(1);
  });

  it("offers Try again once a dead login is reconnected", async () => {
    answers = ["logged_out"];
    const created = await publishNow();
    await advanceTo(Date.now() + MINUTE_MS);
    const blocked = (await world.readPost(created.post.id)).post;

    await world.connectYouTube();
    const unblocked = (await world.readPost(created.post.id)).post;

    expect(blocked).toMatchObject({ status: "failed", retryBlock: "needs_reconnect" });
    expect(unblocked.retryBlock).toBeNull();
  });
});

describe("notifications", () => {
  it("marks notifications read, one or all", async () => {
    answers = ["refuse", "refuse"];
    await publishNow();
    await publishNow();
    await advanceTo(Date.now() + MINUTE_MS);
    const [first] = await listNotifications();

    await world.call("POST", "/api/notifications/mark-read", { ids: [first!.id] });
    const afterOne = await readUnreadCount();
    await world.call("POST", "/api/notifications/mark-read", { ids: "all" });

    expect(afterOne).toBe(1);
    expect(await readUnreadCount()).toBe(0);
    expect((await listNotifications()).every((n) => n.readAt !== null)).toBe(true);
  });
});
