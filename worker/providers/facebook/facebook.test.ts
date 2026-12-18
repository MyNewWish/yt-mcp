// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

import { beforeEach, describe, expect, it } from "vitest";
import type { AccountId, AccountRecord } from "../../../shared/domain";
import { createMemoryCallStore, createRunOnce } from "../../scheduler/run-once";
import { runStep } from "../../scheduler/run-step";
import { BAKERY_PAGE_ID, createFakeFacebook, FACEBOOK_FEED } from "../../testing/fake-facebook";
import { createFakeNetwork } from "../../testing/fake-network";
import { describeProviderContract } from "../../testing/provider-contract";
import { createTestMedia } from "../../testing/test-media";
import { facebookProvider } from "./facebook";

const fakeFacebook = createFakeFacebook();
beforeEach(() => fakeFacebook.reset());

const app = { appId: "1234567890", appSecret: "fb-secret" };
const account: AccountRecord = {
  id: "acc_fb" as AccountId,
  providerId: "facebook",
  platformUserId: BAKERY_PAGE_ID,
  label: "Bakery",
  username: null,
  displayName: "Rye & Co Bakery",
  avatarUrl: null,
  status: "active",
  reconnectAt: null,
  createdAt: 0,
  tokens: { accessToken: "fb-page-bakery", refreshToken: null, expiresAt: null, refreshExpiresAt: null, secret: null },
  meta: {},
};

describeProviderContract({
  provider: facebookProvider,
  app,
  account,
  connect: { callback: { code: "auth-code", state: "s" }, routes: fakeFacebook.routes },
  textPost: { text: "Fresh rye loaves this Saturday", media: [], options: { link: "https://ryeandco.example/saturday" }, routes: fakeFacebook.routes },
  imagePost: {
    text: "Three loaves",
    media: [createTestMedia({ type: "image/jpeg" }, "m1"), createTestMedia({ type: "image/png" }, "m2")],
    options: {},
    routes: fakeFacebook.routes,
  },
  createPostRoute: FACEBOOK_FEED,
  unauthorizedResponse: () => Response.json({ error: { message: "Error validating access token: The session has been invalidated.", type: "OAuthException", code: 190 } }, { status: 400 }),
  rejectedResponse: () => Response.json({ error: { message: "(#100) Invalid parameter", type: "OAuthException", code: 100 } }, { status: 400 }),
});

describe("Facebook specifics", () => {
  const createContext = () => {
    const network = createFakeNetwork(fakeFacebook.routes);
    return { network, ctx: { app, account: structuredClone(account), fetch: network.fetch, saveTokens: async () => {}, now: Date.now, runOnce: createRunOnce(createMemoryCallStore(), "Facebook") } };
  };

  it("adds every Page the user manages in one connect", async () => {
    const { network } = createContext();
    const connect = facebookProvider.connect;
    const pages = connect.kind === "oauth" ? await connect.exchangeCode({ app, redirectUri: "https://f.example/oauth/facebook/callback", code: "c", codeVerifier: null, params: new URLSearchParams(), fetch: network.fetch }) : [];

    expect(pages.map((p) => [p.platformUserId, p.displayName, p.tokens.accessToken, p.tokens.expiresAt])).toEqual([
      [BAKERY_PAGE_ID, "Rye & Co Bakery", "fb-page-bakery", null],
      ["104000000000002", "Rye & Co Café", "fb-page-cafe", null],
    ]);
  });

  it("posts a video from its signed link, once", async () => {
    const { ctx } = createContext();
    const video = createTestMedia({ type: "video/mp4" });

    const result = await runStep(facebookProvider, ctx, { text: "Shaping rye", media: [video], options: {}, state: {}, stepNumber: 1 });

    expect(result).toMatchObject({ kind: "done", url: `https://www.facebook.com/${BAKERY_PAGE_ID}/videos/${fakeFacebook.posts[0]?.id}/` });
    expect(fakeFacebook.posts).toEqual([{ id: expect.any(String), kind: "video", form: expect.objectContaining({ file_url: video.url, description: "Shaping rye" }) }]);
  });

  it("attaches several photos to one post", async () => {
    const { ctx } = createContext();
    const media = [createTestMedia({ type: "image/jpeg" }, "a"), createTestMedia({ type: "image/jpeg" }, "b")];

    const first = await runStep(facebookProvider, ctx, { text: "Two", media, options: {}, state: {}, stepNumber: 1 });
    const second = await runStep(facebookProvider, ctx, { text: "Two", media, options: {}, state: first.kind === "wait" ? first.state : {}, stepNumber: 2 });

    expect(second.kind).toBe("done");
    expect(fakeFacebook.posts[0]?.form).toMatchObject({
      message: "Two",
      "attached_media[0]": JSON.stringify({ media_fbid: fakeFacebook.unpublishedPhotoIds[0] }),
      "attached_media[1]": JSON.stringify({ media_fbid: fakeFacebook.unpublishedPhotoIds[1] }),
    });
  });

  it("never sends again when Facebook fails mid-create", async () => {
    const { network, ctx } = createContext();
    network.on(FACEBOOK_FEED, async (request) => {
      await fakeFacebook.routes[FACEBOOK_FEED]!(request);
      return Response.json({ error: { message: "An unknown error occurred", code: 1 } }, { status: 500 });
    });
    const input = { text: "hi", media: [], options: {}, state: {}, stepNumber: 1 };

    const first = await runStep(facebookProvider, ctx, input);
    const again = await runStep(facebookProvider, ctx, input);

    expect(first).toMatchObject({ kind: "error", isRetryable: false, message: expect.stringContaining("Check Facebook before you retry") });
    expect(again).toMatchObject({ kind: "error", isRetryable: false });
    expect(fakeFacebook.posts).toHaveLength(1);
  });

  it("explains that a link preview needs a post without files", () => {
    const problems = facebookProvider.validatePost?.({ text: "", media: [createTestMedia({ type: "image/jpeg" })], options: { link: "https://ryeandco.example" } });

    expect(problems).toEqual([expect.stringContaining("link preview")]);
  });
});
