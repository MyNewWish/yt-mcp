// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// Automatic and manual retries, and the dashboard notifications they raise (spec "Retries and notifications", seam 1).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AccountSummary, ApiError, Bootstrap, Page, PostDetail } from "../../shared/api";
import type { Notification } from "../../shared/domain";
import { answerBluesky, type FakeBluesky } from "../testing/fake-bluesky";
import { createPostingHarness, type PostingHarness } from "../testing/posting-harness";

const MINUTE_MS = 60_000;

let world: PostingHarness;
let ana: AccountSummary;
let bluesky: FakeBluesky;
/** What Bluesky answers to each create, in order; once used up, it accepts. */
let answers: ("busy" | "refuse")[];

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  world = await createPostingHarness();
  ana = await world.connectBluesky("ana.bsky.social");
  answers = [];
  bluesky = answerBluesky(world.network, {
    onCreate: async (request) => {
      const answer = answers.shift();
      if (answer === "busy") return Response.json({ error: "RateLimitExceeded", message: "Too many requests" }, { status: 429 });
      if (answer === "refuse") return Response.json({ error: "InvalidRequest", message: "Record is invalid" }, { status: 400 });
      return bluesky.create(request);
    },
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function publishNow(accounts: AccountSummary[] = [ana]): Promise<PostDetail> {
  const { body } = await world.call<PostDetail>("POST", "/api/posts", { text: "Rye is back", accountIds: accounts.map((a) => a.id), schedule: { kind: "now" } });
  return body;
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
    const afterFirst = world.countBlueskyCreates();
    await advanceTo(startAt + 2 * MINUTE_MS);
    const afterSecond = world.countBlueskyCreates();
    await advanceTo(startAt + 60 * MINUTE_MS);
    const detail = await world.readPost(created.post.id);

    expect([afterFirst, afterSecond, world.countBlueskyCreates()]).toEqual([1, 2, 4]);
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
    expect(bluesky.posts).toHaveLength(1);
    expect(await listNotifications()).toEqual([]);
  });

  it("fails refused content at once, without retrying", async () => {
    answers = ["refuse"];
    const created = await publishNow();

    await advanceTo(Date.now() + 60 * MINUTE_MS);

    expect(world.countBlueskyCreates()).toBe(1);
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
    expect(world.countBlueskyCreates()).toBe(2);
    expect(detail.deliveries[0]).toMatchObject({ status: "failed", attemptCount: 2 });
    expect(detail.events.map((e) => e.type)).toContain("manual_retry");
    expect(await listNotifications()).toHaveLength(1);
  });

  it("publishes when the retry succeeds", async () => {
    const failed = await failForGood();

    await world.call("POST", `/api/posts/${failed.post.id}/retry`, { deliveryIds: [failed.deliveries[0]!.id] });
    await advanceTo(Date.now() + MINUTE_MS);

    expect((await world.readPost(failed.post.id)).post.status).toBe("published");
    expect(bluesky.posts).toHaveLength(1);
  });

  it("retries every failed Delivery of a post at once", async () => {
    const bo = await world.connectBluesky("bo.bsky.social");
    answers = ["refuse", "refuse"];
    const created = await publishNow([ana, bo]);
    await advanceTo(Date.now() + MINUTE_MS);

    await world.call("POST", `/api/posts/${created.post.id}/retry`, {});
    await advanceTo(Date.now() + MINUTE_MS);

    expect((await world.readPost(created.post.id)).post.status).toBe("published");
    expect(bluesky.posts.map((p) => p.repo).sort()).toEqual(["did:plc:ana", "did:plc:bo"]);
  });

  it("refuses until a dead login is reconnected", async () => {
    const failed = await failForGood();
    await world.env.DB.prepare("UPDATE accounts SET status = 'needs_reconnect' WHERE id = ?").bind(ana.id).run();

    const refused = await world.call<ApiError>("POST", `/api/posts/${failed.post.id}/retry`, {});

    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe("needs_reconnect");
    expect(world.countBlueskyCreates()).toBe(1);
  });

  it("offers Try again once a dead login is reconnected", async () => {
    answers = [];
    bluesky = answerBluesky(world.network, {
      onCreate: async (request) => (answers.length ? bluesky.create(request) : Response.json({ error: "ExpiredToken", message: "Token has expired" }, { status: 400 })),
    });
    world.network.on("POST https://bsky.social/xrpc/com.atproto.server.refreshSession", () => Response.json({ error: "ExpiredToken", message: "Token has expired" }, { status: 400 }));
    world.network.on("POST https://bsky.social/xrpc/com.atproto.server.createSession", () => Response.json({ error: "AuthenticationRequired", message: "Invalid identifier or password" }, { status: 401 }));
    const created = await publishNow();
    await advanceTo(Date.now() + MINUTE_MS);
    const blocked = (await world.readPost(created.post.id)).deliveries[0];

    answerBluesky(world.network);
    await world.connectBluesky("ana.bsky.social");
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
