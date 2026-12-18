// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

import { beforeEach, describe, expect, it } from "vitest";
import type { AccountId, AccountRecord } from "../../../shared/domain";
import { createMemoryCallStore, createRunOnce } from "../../scheduler/run-once";
import { runStep } from "../../scheduler/run-step";
import { createFakeLinkedIn, LINKEDIN_CREATE_POST, LINKEDIN_PART_UPLOAD } from "../../testing/fake-linkedin";
import { createFakeNetwork } from "../../testing/fake-network";
import { describeProviderContract } from "../../testing/provider-contract";
import { createTestMedia } from "../../testing/test-media";
import { linkedinPagesProvider } from "./linkedin-pages";

const fakeLinkedIn = createFakeLinkedIn();
beforeEach(() => fakeLinkedIn.reset());

const app = { clientId: "77pagesapp", clientSecret: "li-pages-secret" };
const account: AccountRecord = {
  id: "acc_lip" as AccountId,
  providerId: "linkedin_pages",
  platformUserId: "2414183",
  label: "Rye & Co Bakery",
  username: null,
  displayName: "Rye & Co Bakery",
  avatarUrl: null,
  status: "active",
  reconnectAt: null,
  createdAt: 0,
  tokens: { accessToken: "li-access", refreshToken: "li-refresh", expiresAt: Date.now() + 30 * 86_400_000, refreshExpiresAt: Date.now() + 300 * 86_400_000, secret: null },
  meta: { authorType: "organization" },
};

describeProviderContract({
  provider: linkedinPagesProvider,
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

describe("LinkedIn Pages specifics", () => {
  function createContext() {
    const network = createFakeNetwork(fakeLinkedIn.routes);
    return { app, account: structuredClone(account), fetch: network.fetch, saveTokens: async () => {}, now: Date.now, runOnce: createRunOnce(createMemoryCallStore(), "LinkedIn Pages") };
  }

  async function publishAll(media: ReturnType<typeof createTestMedia>[]) {
    const ctx = createContext();
    let state = {};
    for (let stepNumber = 1; stepNumber < 20; stepNumber++) {
      const result = await runStep(linkedinPagesProvider, ctx, { text: "Rye", media, options: {}, state, stepNumber });
      if (result.kind !== "wait") return result;
      state = result.state;
    }
    throw new Error("never finished");
  }

  it("posts an image as the company, with the upload owned by the company", async () => {
    const result = await publishAll([createTestMedia({ type: "image/jpeg" }, "a")]);

    expect(result.kind).toBe("done");
    expect(fakeLinkedIn.uploadOwners).toEqual(["urn:li:organization:2414183"]);
    expect(fakeLinkedIn.posts[0]?.body.author).toBe("urn:li:organization:2414183");
  });

  it("posts a video as the company, with the upload owned by the company", async () => {
    const result = await publishAll([createTestMedia({ type: "video/mp4", sizeBytes: 5 * 1024 * 1024 })]);

    expect(result.kind).toBe("done");
    expect(fakeLinkedIn.uploadOwners).toEqual(["urn:li:organization:2414183"]);
    expect(fakeLinkedIn.posts[0]?.body).toMatchObject({ author: "urn:li:organization:2414183", content: { media: { id: "urn:li:video:C5F10" } } });
  });

  it("renews the login when LinkedIn gave a refresh token, and otherwise asks for a reconnect", () => {
    const refresh = linkedinPagesProvider.tokenRefresh!;

    expect(refresh.canRefresh(account.tokens)).toBe(true);
    expect(refresh.canRefresh({ ...account.tokens, refreshToken: null })).toBe(false);
  });
});
