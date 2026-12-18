// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

import { beforeEach, describe, expect, it } from "vitest";
import type { AccountId, AccountRecord } from "../../../shared/domain";
import { createMemoryCallStore, createRunOnce } from "../../scheduler/run-once";
import { runStep } from "../../scheduler/run-step";
import { createFakeInstagram, INSTAGRAM_API, INSTAGRAM_PUBLISH, INSTAGRAM_USER_ID } from "../../testing/fake-instagram";
import { createFakeNetwork } from "../../testing/fake-network";
import { describeProviderContract } from "../../testing/provider-contract";
import { createTestMedia } from "../../testing/test-media";
import { instagramProvider } from "./instagram";

const fakeInstagram = createFakeInstagram();
beforeEach(() => fakeInstagram.reset());

const app = { appId: "1234567890", appSecret: "ig-secret" };
const account: AccountRecord = {
  id: "acc_ig" as AccountId,
  providerId: "instagram",
  platformUserId: INSTAGRAM_USER_ID,
  label: "Brand",
  username: "ryeandco",
  displayName: "Rye & Co",
  avatarUrl: null,
  status: "active",
  reconnectAt: null,
  createdAt: 0,
  tokens: { accessToken: "ig-long", refreshToken: null, expiresAt: Date.now() + 50 * 86_400_000, refreshExpiresAt: Date.now() + 50 * 86_400_000, secret: null },
  meta: {},
};
const photo = (id: string) => createTestMedia({ type: "image/jpeg" }, id);

describeProviderContract({
  provider: instagramProvider,
  app,
  account,
  connect: { callback: { code: "auth-code", state: "s" }, routes: fakeInstagram.routes },
  refresh: { routes: fakeInstagram.routes },
  // Instagram needs media: its "text post" is a photo with a caption.
  textPost: { text: "Fresh rye loaves this Saturday #bread", media: [photo("t1")], options: {}, routes: fakeInstagram.routes },
  imagePost: { text: "Three loaves", media: [photo("m1"), photo("m2")], options: {}, routes: fakeInstagram.routes },
  videoPost: {
    text: "Shaping rye",
    media: [createTestMedia({ type: "video/mp4", sizeBytes: 9 * 1024 * 1024 })],
    options: { coverAtSeconds: 2.5 },
    interruptedRoute: `GET ${INSTAGRAM_API}/*`,
    routes: fakeInstagram.routes,
  },
  createPostRoute: INSTAGRAM_PUBLISH,
  unauthorizedResponse: () => Response.json({ error: { message: "Error validating access token: Session has expired", type: "OAuthException", code: 190 } }, { status: 400 }),
  rejectedResponse: () => Response.json({ error: { message: "The aspect ratio is not supported.", type: "OAuthException", code: 36003, error_user_title: "Invalid aspect ratio" } }, { status: 400 }),
});

describe("Instagram specifics", () => {
  const ctx = () => {
    const network = createFakeNetwork(fakeInstagram.routes);
    return { app, account: structuredClone(account), fetch: network.fetch, saveTokens: async () => {}, now: Date.now, runOnce: createRunOnce(createMemoryCallStore(), "Instagram") };
  };

  it("posts a single video as a Reel with the chosen cover frame", async () => {
    const video = createTestMedia({ type: "video/mp4" });

    await runStep(instagramProvider, ctx(), { text: "Shaping rye", media: [video], options: { coverAtSeconds: 2.5 }, state: {}, stepNumber: 1 });

    expect([...fakeInstagram.containers.values()][0]?.body).toMatchObject({ media_type: "REELS", video_url: video.url, caption: "Shaping rye", thumb_offset: "2500" });
  });

  it("refuses an image Instagram would crop badly, before calling the network", () => {
    const panorama = { ...photo("p"), width: 3000, height: 1000 };

    expect(instagramProvider.validatePost?.({ text: "", media: [panorama], options: {} })).toEqual([expect.stringContaining("between 4:5 (portrait) and 1.91:1")]);
  });

  it("reads how many posts the account has left today", async () => {
    fakeInstagram.quotaUsage = 99;

    expect(await instagramProvider.readAllowance!(ctx())).toEqual([{ action: "post", limit: 100, remainingCount: 1, resetAt: expect.any(Number) }]);
  });
});
