// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * LinkedIn: posts on the member's own profile through the user's "Share on LinkedIn" app. Images and
 * video upload in their own Steps; the post is created through runOnce, because LinkedIn has no
 * idempotency key and an app with only w_member_social can't list the member's posts to check.
 */
import { z } from "zod";
import { defineProvider, ProviderError } from "../../provider";
import { buildLinkedInAuthorizeUrl, callLinkedIn, LINKEDIN_API, LINKEDIN_CONTENT, publishLinkedInPost, refreshLinkedInTokens, requestLinkedInTokens, validateLinkedInPost } from "./linkedin-api";

const SCOPES = ["openid", "profile", "w_member_social"];
const RATE_LIMITS_SOURCE = "https://learn.microsoft.com/en-us/linkedin/consumer/integrations/self-serve/share-on-linkedin";
const FORBIDDEN_HINT = 'Check that your LinkedIn app has the "Share on LinkedIn" product.';

export const linkedinProvider = defineProvider({
  id: "linkedin",
  name: "LinkedIn (personal)",
  icon: "linkedin",
  guide: {
    summary: "Posts to your own profile through your LinkedIn app with the free Share on LinkedIn product. To post as a Company Page, use LinkedIn Pages.",
    portalUrl: "https://www.linkedin.com/developers/apps",
    docsUrl: "https://learn.microsoft.com/en-us/linkedin/consumer/integrations/self-serve/share-on-linkedin",
    estimatedMinutes: 10,
    steps: [
      {
        title: "Create a LinkedIn app",
        body: "Open **LinkedIn Developers › Create app**. LinkedIn asks for a Company Page: pick yours, or create a simple one. The app only posts to *your own* profile.",
        link: { label: "Create a LinkedIn app", url: "https://www.linkedin.com/developers/apps/new" },
      },
      {
        title: "Add the products",
        body: "On the app's **Products** tab, request **Share on LinkedIn** and **Sign In with LinkedIn using OpenID Connect**. Both are approved at once.",
      },
      {
        title: "Add the redirect URL",
        body: "On the **Auth** tab, under **OAuth 2.0 settings**, add this **Authorized redirect URL**.",
        copy: "callbackUrl",
      },
      {
        title: "Copy the keys",
        body: "On the same **Auth** tab, copy the **Client ID** and the **Primary Client Secret** into the form below.",
      },
    ],
    testModeNotes: ["LinkedIn logins last about 60 days and most apps can't renew them: Fanout warns you a week before, and you reconnect in one click."],
  },
  appFields: [
    { key: "clientId", label: "Client ID", help: "On the app's Auth tab.", pattern: "^[A-Za-z0-9]{8,}$" },
    { key: "clientSecret", label: "Primary Client Secret", help: "On the app's Auth tab.", isSecret: true },
  ],
  connect: {
    kind: "oauth",
    scopes: SCOPES,
    pkce: "none",
    buildAuthorizeUrl: ({ app, redirectUri, state }) => buildLinkedInAuthorizeUrl(app, redirectUri, state, SCOPES),
    async exchangeCode({ app, redirectUri, code, fetch }) {
      const tokens = await requestLinkedInTokens(fetch, app, { grant_type: "authorization_code", code, redirect_uri: redirectUri }, "LinkedIn sign-in failed", null);
      const { data: me } = await callLinkedIn(
        { fetch, token: tokens.accessToken, forbiddenHint: FORBIDDEN_HINT },
        `${LINKEDIN_API}/v2/userinfo`,
        { headers: { authorization: `Bearer ${tokens.accessToken}` } },
        "LinkedIn profile lookup",
      );
      if (typeof me.sub !== "string") throw new ProviderError("LinkedIn didn't say which member signed in. Try again.", { isRetryable: true });
      const name = typeof me.name === "string" ? me.name : [me.given_name, me.family_name].filter((part) => typeof part === "string").join(" ");
      return [{ platformUserId: me.sub, username: null, displayName: name || null, avatarUrl: typeof me.picture === "string" ? me.picture : null, tokens, meta: {} }];
    },
  },
  // Only approved partner apps get refresh tokens; others reconnect when the 60-day login ends.
  tokenRefresh: {
    refreshAheadMs: 7 * 86_400_000,
    isRenewedInBackground: false,
    canRefresh: (tokens) => tokens.refreshToken !== null,
    refreshTokens: refreshLinkedInTokens,
  },
  content: LINKEDIN_CONTENT,
  rateLimits: [
    { scope: "account", action: "post", limit: 150, windowMs: 86_400_000, window: { kind: "fixed", resetsAt: "utc_midnight" }, source: RATE_LIMITS_SOURCE },
    { scope: "app", action: "post", limit: 100_000, windowMs: 86_400_000, window: { kind: "fixed", resetsAt: "utc_midnight" }, source: RATE_LIMITS_SOURCE },
  ],
  options: z.object({}),
  validatePost: validateLinkedInPost,
  publish: (ctx, input) => publishLinkedInPost(ctx, input, FORBIDDEN_HINT),
});
