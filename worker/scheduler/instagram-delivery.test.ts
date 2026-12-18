// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// Instagram through the Delivery object (seam 1): post options, signed media links, the live limit.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AccountSummary, ApiError, PostDetail } from "../../shared/api";
import type { Media } from "../../shared/domain";
import { createFakeInstagram } from "../testing/fake-instagram";
import { createPostingHarness, type PostingHarness } from "../testing/posting-harness";
import { ORIGIN } from "../testing/sign-in";

let world: PostingHarness;
let brand: AccountSummary;
const fakeInstagram = createFakeInstagram();

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  world = await createPostingHarness();
  fakeInstagram.reset();
  for (const [route, handler] of Object.entries(fakeInstagram.routes)) world.network.on(route, handler);
  await world.call("PUT", "/api/providers/instagram/app", { values: { appId: "1234567890", appSecret: "ig-secret" } });
  const { body } = await world.call<{ redirectUrl: string }>("POST", "/api/providers/instagram/connect", {});
  await world.call("GET", `/oauth/instagram/callback?code=c&state=${new URL(body.redirectUrl).searchParams.get("state")}`);
  brand = (await world.call<AccountSummary[]>("GET", "/api/accounts")).body[0]!;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function uploadVideo(): Promise<Media> {
  const sizeBytes = 4096;
  return (await world.call<Media>("POST", "/api/media", new Uint8Array(sizeBytes), { "content-type": "video/mp4", "content-length": String(sizeBytes), "x-filename": "shaping.mp4" })).body;
}

async function advanceTo(at: number): Promise<void> {
  await world.env.DELIVERY.runAlarms({ until: at, setClock: (time) => vi.setSystemTime(Math.max(time, Date.now())) });
  vi.setSystemTime(at);
}

it("posts a Reel with the chosen cover, which Instagram fetches from a signed link", async () => {
  const video = await uploadVideo();
  const { body } = await world.call<PostDetail>("POST", "/api/posts", {
    text: "Shaping rye",
    mediaIds: [video.id],
    accountIds: [brand.id],
    optionsByProvider: { instagram: { coverAtSeconds: 2 } },
    schedule: { kind: "now" },
  });

  await advanceTo(Date.now() + 5 * 60_000);
  const reel = [...fakeInstagram.containers.values()][0]?.body;

  expect((await world.readPost(body.post.id)).deliveries[0]?.status).toBe("published");
  expect(reel).toMatchObject({ media_type: "REELS", thumb_offset: "2000" });
  expect(reel?.video_url).toMatch(new RegExp(`^${ORIGIN}/media/${video.id}\\?exp=\\d+&sig=`));
});

it("refuses an option Instagram can't use, naming the field", async () => {
  const video = await uploadVideo();

  const { status, body } = await world.call<ApiError>("POST", "/api/posts", {
    text: "Shaping rye",
    mediaIds: [video.id],
    accountIds: [brand.id],
    optionsByProvider: { instagram: { coverAtSeconds: -1 } },
    schedule: { kind: "now" },
  });

  expect(status).toBe(400);
  expect(body.error.field).toBe("optionsByProvider.instagram.coverAtSeconds");
});

it("waits when Instagram says the day's posts are used up", async () => {
  fakeInstagram.quotaUsage = 100;
  const video = await uploadVideo();
  const { body } = await world.call<PostDetail>("POST", "/api/posts", { text: "Rye", mediaIds: [video.id], accountIds: [brand.id], schedule: { kind: "now" } });

  await advanceTo(Date.now() + 10_000);

  expect((await world.readPost(body.post.id)).deliveries[0]).toMatchObject({ status: "postponed", postponedReason: expect.stringMatching(/Instagram/) });
  expect(fakeInstagram.containers.size).toBe(0);
});
