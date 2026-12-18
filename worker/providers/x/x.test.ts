// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

import { createMemoryCallStore, createRunOnce } from "../../scheduler/run-once";
import { beforeEach, describe, expect, it } from "vitest";
import type { AccountId, AccountRecord, JsonObject } from "../../../shared/domain";
import type { StepResult } from "../../provider";
import { runStep } from "../../scheduler/run-step";
import { createFakeNetwork } from "../../testing/fake-network";
import { createFakeX, X_API, X_CREATE_POST, X_USER_ID } from "../../testing/fake-x";
import { describeProviderContract } from "../../testing/provider-contract";
import { createTestMedia } from "../../testing/test-media";
import { xProvider } from "./x";

const fakeX = createFakeX();
// Posts from one test mustn't be found by the next one's look-up.
beforeEach(() => fakeX.reset());

const app = { clientId: "Y2xpZW50LWlkLWZvci14", clientSecret: "client-secret" };
const account: AccountRecord = {
  id: "acc_x" as AccountId,
  providerId: "x",
  platformUserId: X_USER_ID,
  label: "Brand",
  username: "ryeandco",
  displayName: "Rye & Co",
  avatarUrl: null,
  status: "active",
  reconnectAt: null,
  createdAt: 0,
  tokens: { accessToken: "x-access-0", refreshToken: "x-refresh-0", expiresAt: Date.now() + 3_600_000, refreshExpiresAt: null, secret: null },
  meta: {},
};

describeProviderContract({
  provider: xProvider,
  app,
  account,
  connect: { callback: { code: "auth-code", state: "s" }, routes: fakeX.routes },
  refresh: { routes: fakeX.routes },
  textPost: { text: "Fresh rye loaves this Saturday https://ryeandco.example & more", media: [], options: {}, routes: fakeX.routes },
  imagePost: {
    text: "Three loaves",
    media: [createTestMedia({ type: "image/jpeg" }, "m1"), createTestMedia({ type: "image/png" }, "m2")],
    options: {},
    routes: fakeX.routes,
  },
  videoPost: {
    text: "Shaping rye",
    // Three chunks of 4 MB.
    media: [createTestMedia({ type: "video/mp4", sizeBytes: 9 * 1024 * 1024 })],
    options: {},
    interruptedRoute: `POST ${X_API}/media/upload/*/append`,
    routes: fakeX.routes,
  },
  createPostRoute: X_CREATE_POST,
  unauthorizedResponse: () => Response.json({ title: "Unauthorized", type: "about:blank", status: 401, detail: "Unauthorized" }, { status: 401 }),
  rejectedResponse: () => Response.json({ title: "Forbidden", detail: "You are not allowed to create a Tweet with duplicate content." }, { status: 403 }),
});

describe("X specifics", () => {
  function createContext() {
    const network = createFakeNetwork(fakeX.routes);
    return { network, ctx: { app, account: structuredClone(account), fetch: network.fetch, saveTokens: async () => {}, now: Date.now, runOnce: createRunOnce(createMemoryCallStore(), "X") } };
  }

  async function publish(ctx: ReturnType<typeof createContext>["ctx"], text: string): Promise<StepResult> {
    let state: JsonObject = {};
    for (let stepNumber = 1; stepNumber <= 20; stepNumber++) {
      const result = await runStep(xProvider, ctx, { text, media: [], options: {}, state, stepNumber });
      if (result.kind !== "wait") return result;
      state = result.state;
    }
    throw new Error("Still waiting");
  }

  it("asks for the scopes it needs, with PKCE", () => {
    const url = new URL(xProvider.connect.kind === "oauth" ? xProvider.connect.buildAuthorizeUrl({ app, redirectUri: "https://f.example/oauth/x/callback", state: "st", codeChallenge: "ch" }) : "");

    expect(url.origin + url.pathname).toBe("https://x.com/i/oauth2/authorize");
    expect(url.searchParams.get("scope")).toBe("tweet.read tweet.write users.read offline.access media");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
  });

  it("finds a post whose create X didn't confirm instead of posting it again", async () => {
    const { network, ctx } = createContext();
    network.on(X_CREATE_POST, async (request) => {
      await fakeX.routes[X_CREATE_POST]!(request);
      return new Response("upstream timeout", { status: 503 });
    });

    const result = await publish(ctx, "Rye & sourdough https://ryeandco.example");

    expect(result).toMatchObject({ kind: "done", platformPostId: fakeX.posts[0]?.id, url: `https://x.com/ryeandco/status/${fakeX.posts[0]?.id}` });
    expect(fakeX.posts).toHaveLength(1);
  });

  it("gives up without posting blind when X can't confirm and can't be asked", async () => {
    const { network, ctx } = createContext();
    network.on(X_CREATE_POST, () => new Response("upstream timeout", { status: 503 }));
    // The first look-up finds nothing; after the unconfirmed create, X can't be asked.
    let lookupCount = 0;
    network.on(`GET ${X_API}/users/${X_USER_ID}/tweets`, (request) => (++lookupCount === 1 ? fakeX.routes[`GET ${X_API}/users/${X_USER_ID}/tweets`]!(request) : new Response("down", { status: 503 })));

    const result = await publish(ctx, "hello");
    const creates = network.requests.filter((r) => r.method === "POST" && r.url.pathname === "/2/tweets").length;

    expect(result).toMatchObject({ kind: "error", isRetryable: false });
    expect(creates).toBe(1);
  });

  it("says when the developer app has run out of credits", async () => {
    const { network, ctx } = createContext();
    network.on(X_CREATE_POST, () => Response.json({ title: "CreditsDepleted", detail: "Your enrolled account does not have any credits" }, { status: 402 }));

    const result = await publish(ctx, "hello");

    expect(result).toMatchObject({ kind: "error", isRetryable: false, message: expect.stringContaining("no credits") });
  });

  it("asks for a reconnect when X refuses to renew the login", async () => {
    const { network } = createContext();
    const renewal = xProvider.tokenRefresh!.refreshTokens({ app, account: { ...structuredClone(account), tokens: { ...account.tokens, refreshToken: "revoked" } }, fetch: network.fetch });

    await expect(renewal).rejects.toMatchObject({ needsReconnect: true });
  });

  it("keeps a GIF on its own", () => {
    const gif = createTestMedia({ type: "image/gif" }, "g");
    const photo = createTestMedia({ type: "image/jpeg" }, "p");

    expect(xProvider.validatePost?.({ text: "", media: [gif, photo], options: {} })).toEqual(["X takes a GIF only on its own, without other images."]);
  });
});
