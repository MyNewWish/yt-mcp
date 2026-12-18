// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// Drafts, scheduled times, editing and the cron's re-arming of lost alarms (spec, seam 1).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiError, PostDetail, Settings } from "../../shared/api";
import type { AccountSummary } from "../../shared/api";
import { createPostingHarness, type PostingHarness } from "../testing/posting-harness";
import { runUpkeep } from "../testing/run-upkeep";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const START_AT = Date.UTC(2026, 11, 17, 9, 0);

let world: PostingHarness;
let rye: AccountSummary;
let crumb: AccountSummary;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(START_AT);
  world = await createPostingHarness();
  const channels = await world.connectYouTube();
  rye = channels.find((c) => c.label === "ryeandco")!;
  crumb = channels.find((c) => c.label === "crumbshots")!;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function createPost(body: Record<string, unknown>): Promise<PostDetail> {
  const { status, body: detail } = await world.call<PostDetail>("POST", "/api/posts", {
    text: "Saturday bake",
    mediaIds: [(await world.uploadVideo()).id],
    accountIds: [rye.id],
    optionsByConnector: { youtube: { title: "Rye day" } },
    ...body,
  });
  expect(status).toBe(200);
  return detail;
}

/** The descriptions of the videos YouTube made, in order. */
function readDescriptions(): unknown[] {
  return world.youtube.videos.map((v) => v.metadata.snippet.description);
}

/** Moves the clock forward to `at`, firing every alarm due on the way at its own time, as the runtime would. */
async function advanceTo(at: number): Promise<void> {
  await world.env.DELIVERY.runAlarms({ until: at, setClock: (alarmAt) => vi.setSystemTime(Math.max(alarmAt, Date.now())) });
  vi.setSystemTime(at);
}

async function runCron(): Promise<void> {
  await runUpkeep(world.env);
}

describe("scheduling", () => {
  it("publishes a scheduled post at its time, not before", async () => {
    const runAt = START_AT + 2 * HOUR_MS;
    const created = await createPost({ schedule: { kind: "at", at: runAt } });

    await advanceTo(runAt - 60_000);
    const before = await world.readPost(created.post.id);
    await advanceTo(runAt + MINUTE_MS);
    const after = await world.readPost(created.post.id);

    expect(created.post).toMatchObject({ status: "scheduled", scheduledAt: runAt });
    expect(before.post.status).toBe("scheduled");
    expect(world.countUploadStarts()).toBe(1);
    expect(after.post.status).toBe("published");
    expect(after.events.map((e) => e.type)).toEqual(["created", "scheduled", "publishing", "published", "media_deleted"]);
  });

  it("refuses a time in the past", async () => {
    const { status, body } = await world.call<ApiError>("POST", "/api/posts", {
      text: "Too late",
      mediaIds: [(await world.uploadVideo()).id],
      accountIds: [rye.id],
      optionsByConnector: { youtube: { title: "Rye day" } },
      schedule: { kind: "at", at: START_AT - HOUR_MS },
    });

    expect(status).toBe(400);
    expect(body.error).toMatchObject({ code: "validation", field: "schedule" });
  });
});

describe("drafts", () => {
  it("keeps a draft until it is scheduled, then publishes it", async () => {
    const draft = await createPost({ schedule: { kind: "draft" } });
    await advanceTo(START_AT + HOUR_MS);

    expect((await world.readPost(draft.post.id)).post.status).toBe("draft");
    expect(world.countUploadStarts()).toBe(0);

    const { status } = await world.call("PATCH", `/api/posts/${draft.post.id}`, { schedule: { kind: "now" } });
    await advanceTo(Date.now() + MINUTE_MS);

    expect(status).toBe(200);
    expect((await world.readPost(draft.post.id)).post.status).toBe("published");
  });

  it("saves a draft with no accounts and no text yet", async () => {
    const { status, body } = await world.call<PostDetail>("POST", "/api/posts", { text: "", accountIds: [], schedule: { kind: "draft" } });

    expect(status).toBe(200);
    expect(body.post.status).toBe("draft");
  });
});

describe("editing before publishing", () => {
  it("publishes the edited text to the edited accounts at the new time", async () => {
    const firstAt = START_AT + HOUR_MS;
    const secondAt = START_AT + 3 * HOUR_MS;
    const created = await createPost({ schedule: { kind: "at", at: firstAt } });

    const edited = await world.call<PostDetail>("PATCH", `/api/posts/${created.post.id}`, {
      text: "Sunday bake",
      accountIds: [crumb.id],
      schedule: { kind: "at", at: secondAt },
    });
    await advanceTo(firstAt);
    const atFirstTime = world.countUploadStarts();
    await advanceTo(secondAt + MINUTE_MS);

    expect(edited.body.post).toMatchObject({ text: "Sunday bake", scheduledAt: secondAt, status: "scheduled" });
    expect(atFirstTime).toBe(0);
    expect(readDescriptions()).toEqual(["Sunday bake"]);
    expect((await world.readPost(created.post.id)).deliveries).toEqual([expect.objectContaining({ accountId: crumb.id, status: "published" })]);
  });

  it("keeps a scheduled post scheduled when saving an edit fails", async () => {
    const runAt = START_AT + HOUR_MS;
    const created = await createPost({ schedule: { kind: "at", at: runAt } });
    world.env.DB.failNext = /^DELETE FROM deliveries/;

    const failed = await world.call("PATCH", `/api/posts/${created.post.id}`, { text: "Sunday bake" });
    await advanceTo(runAt + MINUTE_MS);

    expect(failed.status).toBe(500);
    expect(readDescriptions()).toEqual([created.post.text]);
  });

  it("refuses to edit a post once publishing has started", async () => {
    const created = await createPost({ schedule: { kind: "now" } });
    await advanceTo(Date.now());

    const { status, body } = await world.call<ApiError>("PATCH", `/api/posts/${created.post.id}`, { text: "Too late" });

    expect(status).toBe(409);
    expect(body.error.code).toBe("conflict");
  });

  it("checks an edit like a new post", async () => {
    const created = await createPost({ schedule: { kind: "at", at: START_AT + HOUR_MS } });

    const { body } = await world.call<ApiError>("PATCH", `/api/posts/${created.post.id}`, { text: "a".repeat(5001) });

    expect(body.error).toMatchObject({ code: "validation", field: "text" });
  });

  it("cancels a scheduled post that is deleted before its time", async () => {
    const created = await createPost({ schedule: { kind: "at", at: START_AT + HOUR_MS } });

    await world.call("DELETE", `/api/posts/${created.post.id}`);
    await advanceTo(START_AT + 2 * HOUR_MS);

    expect(world.countUploadStarts()).toBe(0);
  });
});

describe("the cron's safety net", () => {
  it("re-arms a Delivery whose alarm went missing, and it publishes once", async () => {
    const runAt = START_AT + HOUR_MS;
    const created = await createPost({ schedule: { kind: "at", at: runAt } });
    const deliveryId = created.deliveries[0]!.id;
    // The alarm is lost (for example, the object's storage was reset).
    await world.env.DELIVERY.get(world.env.DELIVERY.idFromName(deliveryId)).cancel();

    await advanceTo(runAt + 20 * MINUTE_MS);
    expect(world.countUploadStarts()).toBe(0);
    await runCron();
    await advanceTo(Date.now() + MINUTE_MS);

    expect(world.countUploadStarts()).toBe(1);
    expect((await world.readPost(created.post.id)).post.status).toBe("published");
  });

  it("leaves armed Deliveries and drafts alone", async () => {
    const scheduled = await createPost({ schedule: { kind: "at", at: START_AT + 2 * HOUR_MS } });
    await createPost({ schedule: { kind: "draft" } });
    const alarmAt = world.env.DELIVERY.readAlarm(scheduled.deliveries[0]!.id);

    vi.setSystemTime(START_AT + HOUR_MS);
    await runCron();

    expect(world.env.DELIVERY.readAlarm(scheduled.deliveries[0]!.id)).toBe(alarmAt);
    expect(world.env.DELIVERY.states.size).toBe(1);
  });
});

describe("the time zone setting", () => {
  it("defaults to UTC and accepts any IANA time zone", async () => {
    const before = (await world.call<Settings>("GET", "/api/settings")).body;
    const changed = await world.call<Settings>("PATCH", "/api/settings", { timezone: "Europe/Lisbon" });
    const wrong = await world.call<ApiError>("PATCH", "/api/settings", { timezone: "Mars/Olympus" });

    expect(before.timezone).toBe("UTC");
    expect(changed.body.timezone).toBe("Europe/Lisbon");
    expect(wrong.body.error).toMatchObject({ code: "validation", field: "timezone" });
  });
});
