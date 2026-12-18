// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

import { beforeEach, describe, expect, it } from "vitest";
import type { AccountId, AccountRecord, JsonObject } from "../../../shared/domain";
import type { StepResult } from "../../provider";
import { createMemoryCallStore, createRunOnce } from "../../scheduler/run-once";
import { runStep } from "../../scheduler/run-step";
import { createFakeNetwork } from "../../testing/fake-network";
import { createFakeThreads, THREADS_API, THREADS_PUBLISH, THREADS_USER_ID } from "../../testing/fake-threads";
import { describeProviderContract } from "../../testing/provider-contract";
import { createTestMedia } from "../../testing/test-media";
import { threadsProvider } from "./threads";

const fakeThreads = createFakeThreads();
beforeEach(() => fakeThreads.reset());

const app = { appId: "1234567890", appSecret: "th-secret" };
const account: AccountRecord = {
  id: "acc_th" as AccountId,
  providerId: "threads",
  platformUserId: THREADS_USER_ID,
  label: "Brand",
  username: "ryeandco",
  displayName: "Rye & Co",
  avatarUrl: null,
  status: "active",
  reconnectAt: null,
  createdAt: 0,
  tokens: { accessToken: "th-long", refreshToken: null, expiresAt: Date.now() + 50 * 86_400_000, refreshExpiresAt: Date.now() + 50 * 86_400_000, secret: null },
  meta: {},
};

describeProviderContract({
  provider: threadsProvider,
  app,
  account,
  connect: { callback: { code: "auth-code", state: "s" }, routes: fakeThreads.routes },
  refresh: { routes: fakeThreads.routes },
  textPost: { text: "Fresh rye loaves this Saturday #bread", media: [], options: {}, routes: fakeThreads.routes },
  imagePost: {
    text: "Three loaves",
    media: [createTestMedia({ type: "image/jpeg" }, "m1"), createTestMedia({ type: "image/png" }, "m2")],
    options: {},
    routes: fakeThreads.routes,
  },
  videoPost: {
    text: "Shaping rye",
    media: [createTestMedia({ type: "video/mp4", sizeBytes: 9 * 1024 * 1024 })],
    options: {},
    interruptedRoute: `GET ${THREADS_API}/*`,
    routes: fakeThreads.routes,
  },
  createPostRoute: THREADS_PUBLISH,
  unauthorizedResponse: () => Response.json({ error: { message: "Error validating access token: Session has expired", type: "OAuthException", code: 190 } }, { status: 400 }),
  rejectedResponse: () => Response.json({ error: { message: "Param text must be at most 500 characters long.", type: "THApiException", code: 100 } }, { status: 400 }),
});

describe("Threads specifics", () => {
  function createContext() {
    const network = createFakeNetwork(fakeThreads.routes);
    return { network, ctx: { app, account: structuredClone(account), fetch: network.fetch, saveTokens: async () => {}, now: Date.now, runOnce: createRunOnce(createMemoryCallStore(), "Threads") } };
  }

  async function publish(ctx: ReturnType<typeof createContext>["ctx"], text: string, media = [] as ReturnType<typeof createTestMedia>[]): Promise<StepResult> {
    let state: JsonObject = {};
    for (let stepNumber = 1; stepNumber <= 20; stepNumber++) {
      const result = await runStep(threadsProvider, ctx, { text, media, options: {}, state, stepNumber });
      if (result.kind !== "wait") return result;
      state = result.state;
    }
    throw new Error("Still waiting");
  }

  it("confirms a publish whose answer was lost by asking the container, without publishing again", async () => {
    const { network, ctx } = createContext();
    network.on(THREADS_PUBLISH, async (request) => {
      await fakeThreads.routes[THREADS_PUBLISH]!(request);
      return new Response("bad gateway", { status: 502 });
    });

    const result = await publish(ctx, "hello");

    expect(result).toMatchObject({ kind: "done", platformPostId: fakeThreads.posts[0]?.containerId });
    expect(fakeThreads.posts).toHaveLength(1);
  });

  it("puts several files in one carousel, pulling each from its signed link", async () => {
    const { ctx } = createContext();
    const media = [createTestMedia({ type: "image/jpeg" }, "a"), createTestMedia({ type: "video/mp4" }, "b")];

    const result = await publish(ctx, "Two", media);
    const [post] = fakeThreads.posts;

    expect(result.kind).toBe("done");
    expect(post?.body).toMatchObject({ media_type: "CAROUSEL", text: "Two" });
    expect(post?.body.children?.split(",")).toHaveLength(2);
    expect([...fakeThreads.containers.values()].map((c) => c.body.image_url ?? c.body.video_url).filter(Boolean)).toEqual([media[0]!.url, media[1]!.url]);
  });

  it("reads how many posts the profile has left today", async () => {
    const { ctx } = createContext();
    fakeThreads.quotaUsage = 248;

    const allowances = await threadsProvider.readAllowance!(ctx);

    expect(allowances).toEqual([{ action: "post", limit: 250, remainingCount: 2, resetAt: expect.any(Number) }]);
  });
});
