// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

import { beforeEach, describe, expect, it } from "vitest";
import type { AccountId, AccountRecord, JsonObject } from "../../../shared/domain";
import type { StepResult } from "../../provider";
import { createMemoryCallStore, createRunOnce } from "../../scheduler/run-once";
import { runStep } from "../../scheduler/run-step";
import { createFakeNetwork } from "../../testing/fake-network";
import { createFakeTikTok, TIKTOK_INIT, TIKTOK_OPEN_ID, TIKTOK_UPLOAD } from "../../testing/fake-tiktok";
import { describeProviderContract } from "../../testing/provider-contract";
import { createTestMedia } from "../../testing/test-media";
import { planChunks, tiktokProvider } from "./tiktok";

const fakeTikTok = createFakeTikTok();
beforeEach(() => fakeTikTok.reset());

const app = { clientKey: "awabcdefgh12", clientSecret: "tt-secret" };
const account: AccountRecord = {
  id: "acc_tt" as AccountId,
  providerId: "tiktok",
  platformUserId: TIKTOK_OPEN_ID,
  label: "@ryeandco",
  username: "ryeandco",
  displayName: "Rye & Co",
  avatarUrl: null,
  status: "active",
  reconnectAt: null,
  createdAt: 0,
  tokens: { accessToken: "act.tt", refreshToken: "rft.tt", expiresAt: Date.now() + 20 * 3_600_000, refreshExpiresAt: Date.now() + 300 * 86_400_000, secret: null },
  meta: {},
};
const options = { privacyLevel: "SELF_ONLY" };
const MB = 1024 * 1024;

describeProviderContract({
  provider: tiktokProvider,
  app,
  account,
  connect: { callback: { code: "auth-code", state: "s" }, routes: fakeTikTok.routes },
  refresh: { routes: fakeTikTok.routes },
  // TikTok posts only video: its "text post" is a short clip with a caption.
  textPost: { text: "Fresh rye loaves this Saturday #bread", media: [createTestMedia({ type: "video/mp4", sizeBytes: 2 * MB })], options, routes: fakeTikTok.routes },
  videoPost: {
    text: "Shaping rye",
    // Three 10 MB chunks, the last taking the rest.
    media: [createTestMedia({ type: "video/mp4", sizeBytes: 35 * MB })],
    options,
    interruptedRoute: TIKTOK_UPLOAD,
    routes: fakeTikTok.routes,
  },
  createPostRoute: TIKTOK_INIT,
  unauthorizedResponse: () => Response.json({ error: { code: "access_token_invalid", message: "The access token is invalid or not found in the request." } }, { status: 401 }),
  rejectedResponse: () => Response.json({ error: { code: "invalid_params", message: "The privacy level is not valid." } }, { status: 400 }),
});

describe("TikTok specifics", () => {
  function createContext() {
    const network = createFakeNetwork(fakeTikTok.routes);
    return { network, ctx: { app, account: structuredClone(account), fetch: network.fetch, saveTokens: async () => {}, now: Date.now, runOnce: createRunOnce(createMemoryCallStore(), "TikTok") } };
  }

  async function publish(ctx: ReturnType<typeof createContext>["ctx"], input: { text: string; media: ReturnType<typeof createTestMedia>[]; options: JsonObject }): Promise<StepResult> {
    let state: JsonObject = {};
    for (let stepNumber = 1; stepNumber <= 30; stepNumber++) {
      const result = await runStep(tiktokProvider, ctx, { ...input, state, stepNumber });
      if (result.kind !== "wait") return result;
      state = result.state;
    }
    throw new Error("Still waiting");
  }

  it("cuts videos the way TikTok counts chunks", () => {
    expect(planChunks(15 * MB)).toEqual({ chunkBytes: 15 * MB, chunkCount: 1 });
    expect(planChunks(35 * MB)).toEqual({ chunkBytes: 10 * MB, chunkCount: 3 });
    expect(planChunks(20_000 * MB).chunkCount).toBeLessThanOrEqual(1000);
  });

  it("gives the composer the creator, their privacy choices, the switched-off interactions and the consent", async () => {
    const { ctx } = createContext();

    const hints = await tiktokProvider.loadComposerHints!(ctx);

    expect(hints).toEqual({
      notices: ["Posting as **Rye & Co**.", expect.stringContaining("Music Usage Confirmation"), expect.stringContaining("audit")],
      choicesByOption: { privacyLevel: ["PUBLIC_TO_EVERYONE", "MUTUAL_FOLLOW_FRIENDS", "SELF_ONLY"] },
      disabledOptions: ["allowStitch"],
      maxVideoDurationMs: 600_000,
    });
  });

  it("has no default privacy: a post without a choice is refused", () => {
    expect(tiktokProvider.options.safeParse({}).success).toBe(false);
  });

  it("keeps interactions off unless chosen, and off where the creator switched them off", async () => {
    const { ctx } = createContext();

    await publish(ctx, { text: "Rye", media: [createTestMedia({ type: "video/mp4" })], options: { privacyLevel: "PUBLIC_TO_EVERYONE", allowComment: true, allowStitch: true } });

    expect([...fakeTikTok.uploads.values()][0]?.postInfo).toMatchObject({ privacy_level: "PUBLIC_TO_EVERYONE", disable_comment: false, disable_duet: true, disable_stitch: true });
  });

  it("refuses a privacy choice the creator no longer allows, before starting an upload", async () => {
    const { ctx } = createContext();

    const result = await publish(ctx, { text: "Rye", media: [createTestMedia({ type: "video/mp4" })], options: { privacyLevel: "FOLLOWER_OF_CREATOR" } });

    expect(result).toMatchObject({ kind: "error", isRetryable: false, message: expect.stringContaining("can't post with that privacy choice") });
    expect(fakeTikTok.uploads.size).toBe(0);
  });
});
