// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

import { beforeEach } from "vitest";
import type { AccountId, AccountRecord } from "../../../shared/domain";
import { BAKERY_PAGE_ID, createFakeFacebook, FACEBOOK_FEED } from "../../testing/fake-facebook";
import { describeProviderContract } from "../../testing/provider-contract";
import { createTestMedia } from "../../testing/test-media";
import { facebookBusinessProvider } from "./facebook-business";

const fakeFacebook = createFakeFacebook();
beforeEach(() => fakeFacebook.reset());

const account: AccountRecord = {
  id: "acc_fbb" as AccountId,
  providerId: "facebook_business",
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
  provider: facebookBusinessProvider,
  app: { appId: "1234567890", appSecret: "fb-secret" },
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
