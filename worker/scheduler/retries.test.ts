// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// Automatic and manual retries, and the dashboard notifications they raise (spec "Retries and notifications", seam 1).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AccountSummary, ApiError, Bootstrap, Page, PostDetail } from "../../shared/api";
import type { Notification } from "../../shared/domain";
import { YOUTUBE_START_UPLOAD } from "../testing/fake-youtube";
import { createPostingHarness, type PostingHarness } from "../testing/posting-harness";

const MINUTE_MS = 60_000;

let world: PostingHarness;
let rye: AccountSummary;
let crumb: AccountSummary;
/** What YouTube answers to each upload start, in order; once used up, it accepts. */
let answers: ("busy" | "refuse" | "logged_out")[];

const googleError = (status: number, reason: string, message: string) => Response.json({ error: { code: status, message, errors: [{ reason, message }] } }, { status });

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  world = await createPostingHarness();
  [rye, crumb] = (await world.connectYouTube()) as [AccountSummary, AccountSummary];
  answers = [];
  const startUpload = world.youtube.routes[YOUTUBE_START_UPLOAD]!;
  world.network.on(YOUTUBE_START_UPLOAD, async (request) => {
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

async function publishNow(accounts: AccountSummary[] = [rye]): Promise<PostDetail> {
  return (await world.postVideo(accounts, { text: "Rye is back" })).body;
}

/** Runs every alarm due up to `at`, moving the clock with them, and leaves the clock at `at`. */
async function advanceTo(at: number): Promise<void> {
  await world.env.DELIVERY.runAlarms({ until: at, setClock: (time) => vi.setSystemTime(Math.max(time, Date.now())) });
  vi.setSystemTime(at);
}

async function listNotifications(): Promise<Notification[]> {
  return (await world.call<Page<Notification>>("GET", "/api/notifications")).body.items;
}

async function readUnreadCount(): Promise<number> {
  return (await world.call<Bootstrap>("GET", "/api/bootstrap")).body.unreadNotificationCount;
}

describe("automatic retries", () => {
  it("retries a temporary failure after about 1, 5 and 20 minutes, then fails and tells the user", async () => {
    answers = ["busy", "busy", "busy", "busy"];
    const startAt = Date.now();
    const created = await publishNow();

    await advanceTo(startAt + 30_000);
    const afterFirst = world.countUploadStarts();
    await advanceTo(startAt + 2 * MINUTE_MS);
    const afterSecond = world.countUploadStarts();
    await advanceTo(startAt + 60 * MINUTE_MS);
    const detail = await world.readPost(created.post.id);

    expect([afterFirst, afterSecond, world.countUploadStarts()]).toEqual([1, 2, 4]);
    expect(detail.post.status).toBe("failed");
    expect(detail.deliveries[0]).toMatchObject({ status: "failed", attemptCount: 4, autoRetryCount: 3 });
    expect(detail.events.filter((e) => e.type === "retry").map((e) => e.message)).toEqual([
      expect.stringContaining("retrying in 1 min"),
      expect.stringContaining("retrying in 5 min"),
      expect.stringContaining("retrying in 20 min"),
    ]);
    expect(await listNotifications()).toEqual([expect.objectContaining({ kind: "delivery_failed", postId: created.post.id, deliveryId: detail.deliveries[0]?.id, readAt: null })]);
    expect(await readUnreadCount()).toBe(1);
  });

  it("publishes on a retry when the network recovers, without notifying anyone", async () => {
    answers = ["busy"];
    const created = await publishNow();

    await advanceTo(Date.now() + 10 * MINUTE_MS);

    expect((await world.readPost(created.post.id)).post.status).toBe("published");
    expect(world.youtube.videos).toHaveLength(1);
    expect(await listNotifications()).toEqual([]);
  });

  it("fails refused content at once, without retrying", async () => {
    answers = ["refuse"];
    const created = await publishNow();

    await advanceTo(Date.now() + 60 * MINUTE_MS);

    expect(world.countUploadStarts()).toBe(1);
    expect((await world.readPost(created.post.id)).deliveries[0]).toMatchObject({ status: "failed", autoRetryCount: 0 });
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
    expect(world.countUploadStarts()).toBe(2);
    expect(detail.deliveries[0]).toMatchObject({ status: "failed", attemptCount: 2 });
    expect(detail.events.map((e) => e.type)).toContain("manual_retry");
    expect(await listNotifications()).toHaveLength(1);
  });

  it("publishes when the retry succeeds", async () => {
    const failed = await failForGood();

    await world.call("POST", `/api/posts/${failed.post.id}/retry`, { deliveryIds: [failed.deliveries[0]!.id] });
    await advanceTo(Date.now() + MINUTE_MS);

    expect((await world.readPost(failed.post.id)).post.status).toBe("published");
    expect(world.youtube.videos).toHaveLength(1);
  });

  it("retries every failed Delivery of a post at once", async () => {
    answers = ["refuse", "refuse"];
    const created = await publishNow([rye, crumb]);
    await advanceTo(Date.now() + MINUTE_MS);

    await world.call("POST", `/api/posts/${created.post.id}/retry`, {});
    await advanceTo(Date.now() + MINUTE_MS);

    expect((await world.readPost(created.post.id)).post.status).toBe("published");
    expect(world.youtube.videos).toHaveLength(2);
  });

  it("refuses until a dead login is reconnected", async () => {
    const failed = await failForGood();
    await world.env.DB.prepare("UPDATE accounts SET status = 'needs_reconnect' WHERE id = ?").bind(rye.id).run();

    const refused = await world.call<ApiError>("POST", `/api/posts/${failed.post.id}/retry`, {});

    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe("needs_reconnect");
    expect(world.countUploadStarts()).toBe(1);
  });

  it("offers Try again once a dead login is reconnected", async () => {
    answers = ["logged_out"];
    const created = await publishNow();
    await advanceTo(Date.now() + MINUTE_MS);
    const blocked = (await world.readPost(created.post.id)).deliveries[0];

    await world.connectYouTube();
    const unblocked = (await world.readPost(created.post.id)).deliveries[0];

    expect(blocked).toMatchObject({ status: "failed", retryBlock: "needs_reconnect" });
    expect(unblocked?.retryBlock).toBeNull();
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
