// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * Threads: the user's own Meta app with the Threads use case. Text, one image or video, or a carousel
 * of up to 20, through Meta's container flow; Threads fetches media from Fanout's signed links.
 */
import { z } from "zod";
import type { JsonObject, Tokens } from "../../../shared/domain";
import { defineProvider, ProviderError, type Fetch, type MediaHandle } from "../../provider";
import { ALLOWANCE_REREAD_MS, callGraph, continueContainerPost, META_REFRESH_AHEAD_MS, readGraphId, sendGraph, toGraphError, type ContainerPlan } from "../meta/graph";

const HOST = "https://graph.threads.net";
const API = `${HOST}/v1.0`;
const SCOPES = ["threads_basic", "threads_content_publish"];
/** https://developers.facebook.com/docs/threads/overview */
const MAX_CAROUSEL_COUNT = 20;
const LIMITS_SOURCE = "https://developers.facebook.com/docs/threads/overview";
const DEFAULT_TOKEN_LIFETIME_S = 60 * 86_400;

function toTokens(data: JsonObject): Tokens {
  const expiresAt = Date.now() + (Number(data.expires_in) || DEFAULT_TOKEN_LIFETIME_S) * 1000;
  // No refresh token: the login renews itself while valid, so the deadline is its own expiry.
  return { accessToken: String(data.access_token), refreshToken: null, expiresAt, refreshExpiresAt: expiresAt, secret: null };
}

/** The containers for a post: text alone, one file, or a carousel. */
export function planThreadsPost(text: string, media: MediaHandle[]): ContainerPlan {
  const describe = (m: MediaHandle): Record<string, string> => (m.kind === "video" ? { media_type: "VIDEO", video_url: m.url } : { media_type: "IMAGE", image_url: m.url });
  if (media.length > 1) {
    return { children: media.map((m) => ({ ...describe(m), is_carousel_item: "true" })), buildMain: (ids) => ({ media_type: "CAROUSEL", children: ids.join(","), text }) };
  }
  const [only] = media;
  const main: Record<string, string> = only ? { ...describe(only), text } : { media_type: "TEXT", text };
  return { children: [], buildMain: () => main };
}

async function exchangeForLongLived(fetch: Fetch, appSecret: string, shortToken: string): Promise<Tokens> {
  const answer = await sendGraph(fetch, `${HOST}/access_token?grant_type=th_exchange_token&client_secret=${encodeURIComponent(appSecret)}`, shortToken);
  // Without the exchange the login lasts an hour; carry on with it rather than fail the connect.
  return answer.response.ok && typeof answer.data.access_token === "string" ? toTokens(answer.data) : toTokens({ access_token: shortToken, expires_in: 3600 });
}

export const threadsProvider = defineProvider({
  id: "threads",
  name: "Threads",
  icon: "threads",
  guide: {
    summary: "Uses your own Meta app with the Threads use case; free.",
    portalUrl: "https://developers.facebook.com/apps",
    docsUrl: "https://developers.facebook.com/docs/threads",
    estimatedMinutes: 15,
    steps: [
      {
        title: "Create a Meta app for Threads",
        body: "In **Meta for Developers › My Apps › Create app**, choose the use case **Access the Threads API**. Name it **Fanout**.",
        link: { label: "Open Meta for Developers", url: "https://developers.facebook.com/apps/creation/" },
      },
      {
        title: "Add the permissions",
        body: "Under **Use cases › Access the Threads API › Customize**, add **threads_basic** and **threads_content_publish**.",
      },
      {
        title: "Add the callback URL",
        body: "In the same place, open **Settings** and paste this into **Redirect Callback URLs**. Fill the uninstall and delete callbacks with the same address.",
        copy: "callbackUrl",
      },
      {
        title: "Add yourself as a tester",
        body: "Until the app is published, only testers can connect: under **App roles › Roles**, add your Threads account as a **Threads Tester**, then accept the invite in Threads under **Settings › Account › Website permissions**.",
      },
      {
        title: "Copy the app keys",
        body: "Under **Use cases › Access the Threads API › Settings**, copy the **Threads app ID** and **Threads app secret** into the form below.",
      },
    ],
    testModeNotes: ["An unpublished app only posts for its testers. That's fine for your own accounts."],
  },
  appFields: [
    { key: "appId", label: "Threads app ID", help: "Not the Meta app ID: the one under the Threads use case's settings.", pattern: "^[0-9]{6,}$" },
    { key: "appSecret", label: "Threads app secret", isSecret: true },
  ],
  connect: {
    kind: "oauth",
    scopes: SCOPES,
    pkce: "none",
    buildAuthorizeUrl({ app, redirectUri, state }) {
      const url = new URL("https://threads.net/oauth/authorize");
      url.search = new URLSearchParams({ client_id: app.appId ?? "", redirect_uri: redirectUri, scope: SCOPES.join(","), response_type: "code", state }).toString();
      return url.toString();
    },
    async exchangeCode({ app, redirectUri, code, fetch }) {
      if (!app.appId || !app.appSecret) throw new ProviderError("Add your Threads app ID and secret first.");
      const response = await fetch(`${HOST}/oauth/access_token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ client_id: app.appId, client_secret: app.appSecret, grant_type: "authorization_code", redirect_uri: redirectUri, code }),
      });
      const data = (await response.json().catch(() => ({}))) as JsonObject;
      if (!response.ok || typeof data.access_token !== "string") throw toGraphError(response.status, data, response, "Threads sign-in failed");
      const tokens = await exchangeForLongLived(fetch, app.appSecret, data.access_token);
      const me = await callGraph(fetch, `${API}/me?fields=id,username,name,threads_profile_picture_url`, tokens.accessToken, "Threads profile lookup");
      const id = readGraphId(me);
      if (!id) throw new ProviderError("Threads didn't say which profile signed in. Try again.", { isRetryable: true });
      const username = typeof me.username === "string" ? me.username : null;
      return [
        {
          platformUserId: id,
          username,
          displayName: typeof me.name === "string" && me.name ? me.name : username,
          avatarUrl: typeof me.threads_profile_picture_url === "string" ? me.threads_profile_picture_url : null,
          tokens,
          meta: {},
        },
      ];
    },
  },
  // Long-lived logins renew themselves while valid and at least a day old:
  // https://developers.facebook.com/docs/threads/get-started/long-lived-tokens
  tokenRefresh: {
    refreshAheadMs: META_REFRESH_AHEAD_MS,
    isRenewedInBackground: true,
    canRefresh: () => true,
    async refreshTokens(ctx) {
      const data = await callGraph(ctx.fetch, `${HOST}/refresh_access_token?grant_type=th_refresh_token`, ctx.account.tokens.accessToken, "Threads login renewal");
      if (typeof data.access_token !== "string") throw new ProviderError("Threads didn't renew the login. Reconnect the account.", { needsReconnect: true });
      return toTokens(data);
    },
  },
  content: {
    maxChars: 500,
    // Emoji count by their UTF-8 bytes (the overview page).
    charCount: "utf8_bytes",
    needsMedia: false,
    images: { maxCount: MAX_CAROUSEL_COUNT, types: ["image/jpeg", "image/png"], maxBytes: 8 * 1024 * 1024 },
    videos: { maxCount: MAX_CAROUSEL_COUNT, types: ["video/mp4", "video/quicktime"], maxBytes: 1024 * 1024 * 1024, maxDurationMs: 300_000 },
    allowsMixedMedia: true,
  },
  rateLimits: [{ scope: "account", action: "post", limit: 250, windowMs: 86_400_000, window: { kind: "rolling" }, source: LIMITS_SOURCE }],
  options: z.object({}),
  validatePost(post) {
    if (post.media.length > MAX_CAROUSEL_COUNT) return [`Threads takes at most ${MAX_CAROUSEL_COUNT} files in one post.`];
    if (!post.text.trim() && post.media.length === 0) return ["A Threads post needs text, an image or a video."];
    return [];
  },
  async readAllowance(ctx) {
    const data = await callGraph(ctx.fetch, `${API}/${ctx.account.platformUserId}/threads_publishing_limit?fields=quota_usage,config`, ctx.account.tokens.accessToken, "Threads limit check");
    const [row] = Array.isArray(data.data) ? (data.data as Record<string, unknown>[]) : [];
    const config = (row?.config ?? {}) as Record<string, unknown>;
    const limit = Number(config.quota_total);
    if (!row || !Number.isFinite(limit)) return [];
    // A rolling day with no reset time given: read it again within the hour.
    return [{ action: "post", limit, remainingCount: Math.max(0, limit - Number(row.quota_usage ?? 0)), resetAt: Date.now() + ALLOWANCE_REREAD_MS }];
  },
  publish(ctx, input) {
    const userUrl = `${API}/${ctx.account.platformUserId}`;
    return continueContainerPost(
      ctx,
      {
        name: "Threads",
        createUrl: `${userUrl}/threads`,
        publishUrl: `${userUrl}/threads_publish`,
        buildStatusUrl: (id) => `${API}/${id}?fields=status,error_message`,
        statusField: "status",
        async findPermalink(postId) {
          const data = await callGraph(ctx.fetch, `${API}/${postId}?fields=permalink`, ctx.account.tokens.accessToken, "Threads link lookup");
          if (typeof data.permalink === "string" && data.permalink.startsWith("https://")) return data.permalink;
          return ctx.account.username ? `https://www.threads.net/@${ctx.account.username}` : null;
        },
      },
      planThreadsPost(input.text, input.media),
      input.state,
    );
  },
});
