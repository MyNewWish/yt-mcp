// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// Threads through the Delivery object (seam 1): the publishing limit read live from the network.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AccountSummary, PostDetail } from "../../shared/api";
import { createFakeThreads } from "../testing/fake-threads";
import { createPostingHarness, type PostingHarness } from "../testing/posting-harness";

const HOUR_MS = 3_600_000;
let world: PostingHarness;
let profile: AccountSummary;
const fakeThreads = createFakeThreads();

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  world = await createPostingHarness();
  fakeThreads.reset();
  for (const [route, handler] of Object.entries(fakeThreads.routes)) world.network.on(route, handler);
  await world.call("PUT", "/api/providers/threads/app", { values: { appId: "1234567890", appSecret: "th-secret" } });
  const { body } = await world.call<{ redirectUrl: string }>("POST", "/api/providers/threads/connect", {});
  await world.call("GET", `/oauth/threads/callback?code=c&state=${new URL(body.redirectUrl).searchParams.get("state")}`);
  profile = (await world.call<AccountSummary[]>("GET", "/api/accounts")).body[0]!;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function publishNow(): Promise<PostDetail> {
  const { body } = await world.call<PostDetail>("POST", "/api/posts", { text: "Rye is back", accountIds: [profile.id], schedule: { kind: "now" } });
  return body;
}

async function advanceTo(at: number): Promise<void> {
  await world.env.DELIVERY.runAlarms({ until: at, setClock: (time) => vi.setSystemTime(Math.max(time, Date.now())) });
  vi.setSystemTime(at);
}

const countLimitReads = () => world.network.requests.filter((r) => r.url.pathname.endsWith("/threads_publishing_limit")).length;

it("waits when Threads says the profile's posts for the day are used up, then posts once there's room", async () => {
  // 250 posts made elsewhere: Fanout's own count knows nothing of them.
  fakeThreads.quotaUsage = 250;
  const startAt = Date.now();
  const created = await publishNow();

  await advanceTo(startAt + 10_000);
  const waiting = await world.readPost(created.post.id);
  const containersWhileWaiting = fakeThreads.containers.size;
  fakeThreads.quotaUsage = 200;
  await advanceTo(startAt + 2 * HOUR_MS);
  const later = await world.readPost(created.post.id);

  expect(waiting.deliveries[0]).toMatchObject({ status: "postponed", attemptCount: 0, runAt: expect.any(Number) });
  expect(waiting.deliveries[0]?.postponedReason).toMatch(/Threads/);
  expect(containersWhileWaiting).toBe(0);
  expect(later.deliveries[0]?.status).toBe("published");
  expect(fakeThreads.posts).toHaveLength(1);
});

it("reads the limit at most once an hour", async () => {
  const startAt = Date.now();
  await publishNow();
  await publishNow();

  await advanceTo(startAt + 5 * 60_000);

  expect(fakeThreads.posts).toHaveLength(2);
  expect(countLimitReads()).toBe(1);
});
