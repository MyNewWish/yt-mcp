// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

import { beforeEach, describe, expect, it } from "vitest";
import type { AccountId, AccountRecord } from "../../../shared/domain";
import { createMemoryCallStore, createRunOnce } from "../../scheduler/run-once";
import { runStep } from "../../scheduler/run-step";
import { createFakeLinkedIn, LINKEDIN_CREATE_POST, LINKEDIN_MEMBER_ID, LINKEDIN_PART_UPLOAD } from "../../testing/fake-linkedin";
import { createFakeNetwork } from "../../testing/fake-network";
import { describeProviderContract } from "../../testing/provider-contract";
import { createTestMedia } from "../../testing/test-media";
import { linkedinProvider } from "./linkedin";
import { escapeCommentary } from "./linkedin-api";

const fakeLinkedIn = createFakeLinkedIn();
beforeEach(() => fakeLinkedIn.reset());

const app = { clientId: "86abcdefgh", clientSecret: "li-secret" };
const account: AccountRecord = {
  id: "acc_li" as AccountId,
  providerId: "linkedin",
  platformUserId: LINKEDIN_MEMBER_ID,
  label: "Ana",
  username: null,
  displayName: "Ana Rye",
  avatarUrl: null,
  status: "active",
  reconnectAt: null,
  createdAt: 0,
  tokens: { accessToken: "li-access", refreshToken: "li-refresh", expiresAt: Date.now() + 30 * 86_400_000, refreshExpiresAt: Date.now() + 300 * 86_400_000, secret: null },
  meta: {},
};

describeProviderContract({
  provider: linkedinProvider,
  app,
  account,
  connect: { callback: { code: "auth-code", state: "s" }, routes: fakeLinkedIn.routes },
  refresh: { routes: fakeLinkedIn.routes },
  textPost: { text: "Fresh rye loaves this Saturday (pre-order) #bread", media: [], options: {}, routes: fakeLinkedIn.routes },
  imagePost: {
    text: "Three loaves",
    media: [createTestMedia({ type: "image/jpeg" }, "m1"), createTestMedia({ type: "image/png" }, "m2")],
    options: {},
    routes: fakeLinkedIn.routes,
  },
  videoPost: {
    text: "Shaping rye",
    media: [createTestMedia({ type: "video/mp4", sizeBytes: 9 * 1024 * 1024 })],
    options: {},
    interruptedRoute: LINKEDIN_PART_UPLOAD,
    routes: fakeLinkedIn.routes,
  },
  createPostRoute: LINKEDIN_CREATE_POST,
  unauthorizedResponse: () => Response.json({ status: 401, serviceErrorCode: 65601, code: "REVOKED_ACCESS_TOKEN", message: "The token used in the request has been revoked by the user" }, { status: 401 }),
  rejectedResponse: () => Response.json({ status: 422, message: "ERROR :: /commentary :: is too long" }, { status: 422 }),
});

describe("LinkedIn specifics", () => {
  function createContext() {
    const network = createFakeNetwork(fakeLinkedIn.routes);
    const ctx = { app, account: structuredClone(account), fetch: network.fetch, saveTokens: async () => {}, now: Date.now, runOnce: createRunOnce(createMemoryCallStore(), "LinkedIn") };
    return { network, ctx };
  }

  it("escapes the characters LinkedIn reads as markup, so the post isn't cut short", () => {
    expect(escapeCommentary("Rye (fresh) #bread @ana [new] *50%* off_today")).toBe("Rye \\(fresh\\) \\#bread \\@ana \\[new\\] \\*50%\\* off\\_today");
  });

  it("puts several images in one post", async () => {
    const { ctx } = createContext();
    const media = [createTestMedia({ type: "image/jpeg" }, "a"), createTestMedia({ type: "image/png" }, "b")];

    const result = await runStep(linkedinProvider, ctx, { text: "Two", media, options: {}, state: {}, stepNumber: 1 });

    expect(result.kind).toBe("done");
    expect(fakeLinkedIn.posts[0]?.body.content).toEqual({ multiImage: { images: [{ id: "urn:li:image:C4D1" }, { id: "urn:li:image:C4D2" }] } });
  });

  it("never sends again when LinkedIn fails mid-create; it asks the user to check", async () => {
    const { network, ctx } = createContext();
    network.on(LINKEDIN_CREATE_POST, async (request) => {
      await fakeLinkedIn.routes[LINKEDIN_CREATE_POST]!(request);
      return Response.json({ message: "Internal Server Error" }, { status: 500 });
    });

    const first = await runStep(linkedinProvider, ctx, { text: "hi", media: [], options: {}, state: {}, stepNumber: 1 });
    const again = await runStep(linkedinProvider, ctx, { text: "hi", media: [], options: {}, state: {}, stepNumber: 1 });

    expect(first).toMatchObject({ kind: "error", isRetryable: false, message: expect.stringContaining("Check LinkedIn before you retry") });
    expect(again).toMatchObject({ kind: "error", isRetryable: false });
    expect(fakeLinkedIn.posts).toHaveLength(1);
  });

  it("rejects a video LinkedIn would refuse as too short", () => {
    const clip = { ...createTestMedia({ type: "video/mp4", sizeBytes: 200 * 1024 }), durationMs: 1500 };

    expect(linkedinProvider.validatePost?.({ text: "", media: [clip], options: {} })).toEqual(["LinkedIn needs a video of at least 3 seconds."]);
  });

  it("reads the profile at connect", async () => {
    const network = createFakeNetwork(fakeLinkedIn.routes);
    const connect = linkedinProvider.connect;
    const accounts = connect.kind === "oauth" ? await connect.exchangeCode({ app, redirectUri: "https://f.example/oauth/linkedin/callback", code: "c", codeVerifier: null, params: new URLSearchParams(), fetch: network.fetch }) : [];

    expect(accounts).toMatchObject([{ platformUserId: LINKEDIN_MEMBER_ID, displayName: "Ana Rye" }]);
    expect(network.requests.find((r) => r.url.pathname === "/v2/userinfo")?.headers.get("authorization")).toBe("Bearer li-access");
  });
});
