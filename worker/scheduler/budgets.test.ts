// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// Per-Account rate-limit Budgets: postponing instead of failing (spec "Scheduling, retries and budgets", seam 1).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AccountSummary, PostDetail } from "../../shared/api";
import type { BudgetCheck } from "../../shared/domain";
import type { RateLimit } from "../../shared/provider-data";
import { blueskyProvider } from "../providers/bluesky/bluesky";
import { answerBluesky } from "../testing/fake-bluesky";
import { createPostingHarness, type PostingHarness } from "../testing/posting-harness";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
/** Thursday 17 December 2026, 10:00 UTC. */
const START_AT = Date.UTC(2026, 11, 17, 10, 0);
const SOURCE = "https://docs.bsky.app/docs/advanced-guides/rate-limits";

let world: PostingHarness;
let ana: AccountSummary;
let bo: AccountSummary;
const declaredLimits = blueskyProvider.rateLimits;

/** Replaces Bluesky's declared limits with small ones for this test. */
function limitBluesky(limits: RateLimit[]) {
  blueskyProvider.rateLimits = limits;
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(START_AT);
  world = await createPostingHarness();
  ana = await world.connectBluesky("ana.bsky.social");
  bo = await world.connectBluesky("bo.bsky.social");
});
afterEach(() => {
  blueskyProvider.rateLimits = declaredLimits;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function publishNow(text: string, account = ana): Promise<PostDetail> {
  const { body } = await world.call<PostDetail>("POST", "/api/posts", { text, accountIds: [account.id], schedule: { kind: "now" } });
  // Bluesky posts in two Steps a second or so apart.
  await advanceTo(Date.now() + 30_000);
  return world.readPost(body.post.id);
}

async function advanceTo(at: number): Promise<void> {
  await world.env.DELIVERY.runAlarms({ until: at, setClock: (time) => vi.setSystemTime(Math.max(time, Date.now())) });
  vi.setSystemTime(at);
}

async function listAccounts(): Promise<AccountSummary[]> {
  return (await world.call<AccountSummary[]>("GET", "/api/accounts")).body;
}

describe("a rolling limit", () => {
  beforeEach(() => limitBluesky([{ scope: "account", action: "post", limit: 2, windowMs: HOUR_MS, window: { kind: "rolling" }, source: SOURCE }]));

  it("postpones a post over the limit, says why, and publishes it once the window allows; waiting isn't an attempt", async () => {
    await publishNow("one");
    vi.setSystemTime(START_AT + 5 * MINUTE_MS);
    await publishNow("two");
    vi.setSystemTime(START_AT + 10 * MINUTE_MS);

    const third = await publishNow("three");
    await advanceTo(START_AT + 59 * MINUTE_MS);
    const stillWaiting = world.bluesky.posts.length;
    await advanceTo(START_AT + 61 * MINUTE_MS);
    const done = await world.readPost(third.post.id);

    expect(third.deliveries[0]).toMatchObject({ status: "postponed", attemptCount: 0, runAt: START_AT + HOUR_MS });
    expect(third.deliveries[0]?.postponedReason).toMatch(/Bluesky.*limit/);
    expect(third.events.map((e) => e.type)).toContain("postponed");
    expect(stillWaiting).toBe(2);
    expect(done.deliveries[0]).toMatchObject({ status: "published", attemptCount: 1 });
    expect(world.bluesky.posts.map((p) => p.text)).toEqual(["one", "two", "three"]);
  });

  it("gives back the allowance of an attempt that failed", async () => {
    let shouldRefuse = true;
    const bluesky = answerBluesky(world.network, {
      onCreate: async (request) => (shouldRefuse ? Response.json({ error: "InvalidRequest", message: "Record is invalid" }, { status: 400 }) : bluesky.create(request)),
    });
    await publishNow("refused");
    await publishNow("also refused");
    shouldRefuse = false;

    const accepted = await publishNow("accepted");

    expect(accepted.post.status).toBe("published");
  });

  it("keeps each Account's allowance separate", async () => {
    await publishNow("one");
    await publishNow("two");

    const fromBo = await publishNow("hello", bo);

    expect(fromBo.post.status).toBe("published");
  });

  it("shows each Account's remaining allowance", async () => {
    await publishNow("one");

    const accounts = await listAccounts();

    expect(accounts.find((a) => a.id === ana.id)?.budgets).toEqual([
      { providerId: "bluesky", accountId: ana.id, action: "post", limit: 2, usedCount: 1, remainingCount: 1, resetAt: START_AT + HOUR_MS, source: "declared" },
    ]);
    expect(accounts.find((a) => a.id === bo.id)?.budgets[0]).toMatchObject({ usedCount: 0, remainingCount: 2 });
  });

  it("tells the composer when a post would have to wait, and until when", async () => {
    await publishNow("one");
    await publishNow("two");

    const { body } = await world.call<BudgetCheck[]>("POST", "/api/budgets/check", { accountIds: [ana.id, bo.id], at: Date.now() });

    expect(body).toEqual([
      expect.objectContaining({ accountId: ana.id, isWithinBudget: false, earliestAt: START_AT + HOUR_MS }),
      expect.objectContaining({ accountId: bo.id, isWithinBudget: true, earliestAt: Date.now() }),
    ]);
  });
});

describe("a daily limit that resets at a fixed time", () => {
  it("waits for the next reset", async () => {
    limitBluesky([{ scope: "account", action: "post", limit: 1, windowMs: 24 * HOUR_MS, window: { kind: "fixed", resetsAt: "utc_midnight" }, source: SOURCE }]);
    await publishNow("today");

    const tomorrow = await publishNow("tomorrow");

    expect(tomorrow.deliveries[0]).toMatchObject({ status: "postponed", runAt: Date.UTC(2026, 11, 18) });
  });

  it("knows Pacific midnight moves with daylight saving", async () => {
    limitBluesky([{ scope: "account", action: "post", limit: 1, windowMs: 24 * HOUR_MS, window: { kind: "fixed", resetsAt: "pacific_midnight" }, source: SOURCE }]);
    await publishNow("today");

    const next = await publishNow("next");

    // 17 December is winter time in California: UTC−8.
    expect(next.deliveries[0]?.runAt).toBe(Date.UTC(2026, 11, 18, 8));
  });
});
