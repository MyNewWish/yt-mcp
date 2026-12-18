// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

// TikTok through the Worker (seam 1): the composer's creator info, the required privacy choice, posting.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AccountSummary, ApiError, PostDetail, ProviderSummary } from "../../shared/api";
import type { Media } from "../../shared/domain";
import type { ComposerHints } from "../../shared/provider-data";
import { createFakeTikTok } from "../testing/fake-tiktok";
import { createPostingHarness, type PostingHarness } from "../testing/posting-harness";

let world: PostingHarness;
let creator: AccountSummary;
let video: Media;
const fakeTikTok = createFakeTikTok();

beforeEach(async () => {
  world = await createPostingHarness();
  fakeTikTok.reset();
  for (const [route, handler] of Object.entries(fakeTikTok.routes)) world.network.on(route, handler);
  await world.call("PUT", "/api/providers/tiktok/app", { values: { clientKey: "awabcdefgh12", clientSecret: "tt-secret" } });
  const { body } = await world.call<{ redirectUrl: string }>("POST", "/api/providers/tiktok/connect", {});
  await world.call("GET", `/oauth/tiktok/callback?code=c&state=${new URL(body.redirectUrl).searchParams.get("state")}`);
  creator = (await world.call<AccountSummary[]>("GET", "/api/accounts")).body[0]!;
  const sizeBytes = 4096;
  video = (await world.call<Media>("POST", "/api/media", new Uint8Array(sizeBytes), { "content-type": "video/mp4", "content-length": String(sizeBytes), "x-filename": "shaping.mp4" })).body;
});
afterEach(() => vi.unstubAllGlobals());

it("tells the composer who is posting, what they may choose and the consent to show", async () => {
  const providers = (await world.call<ProviderSummary[]>("GET", "/api/providers")).body;
  const { body: hints } = await world.call<ComposerHints>("GET", `/api/accounts/${creator.id}/composer-hints`);
  const tiktok = providers.find((p) => p.id === "tiktok");

  expect(tiktok?.hasComposerHints).toBe(true);
  expect(tiktok?.optionsSchema.required).toEqual(["privacyLevel"]);
  expect(hints.notices[0]).toBe("Posting as **Rye & Co**.");
  expect(hints.choicesByOption.privacyLevel).toEqual(["PUBLIC_TO_EVERYONE", "MUTUAL_FOLLOW_FRIENDS", "SELF_ONLY"]);
  expect(hints.disabledOptions).toEqual(["allowStitch"]);
});

it("won't post until a privacy choice is made, but keeps a draft without one", async () => {
  const post = { text: "Shaping rye", mediaIds: [video.id], accountIds: [creator.id] };

  const refused = await world.call<ApiError>("POST", "/api/posts", { ...post, schedule: { kind: "now" } });
  const draft = await world.call<PostDetail>("POST", "/api/posts", { ...post, schedule: { kind: "draft" } });

  expect(refused.status).toBe(400);
  expect(refused.body.error).toMatchObject({ field: "optionsByProvider.tiktok.privacyLevel", message: "TikTok: Choose who can view the TikTok video." });
  expect(draft.status).toBe(200);
});

it("posts the video once with the chosen privacy and interactions off by default", async () => {
  const { body } = await world.call<PostDetail>("POST", "/api/posts", {
    text: "Shaping rye",
    mediaIds: [video.id],
    accountIds: [creator.id],
    optionsByProvider: { tiktok: { privacyLevel: "SELF_ONLY" } },
    schedule: { kind: "now" },
  });

  await world.env.DELIVERY.runAlarms();

  expect((await world.readPost(body.post.id)).deliveries[0]?.status).toBe("published");
  expect(fakeTikTok.published).toHaveLength(1);
  expect(fakeTikTok.published[0]?.postInfo).toMatchObject({ privacy_level: "SELF_ONLY", disable_comment: true, disable_duet: true, disable_stitch: true });
});
