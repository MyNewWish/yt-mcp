// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * Instagram (professional accounts, Instagram Login): a photo, a Reel, or a carousel, through Meta's
 * container flow; Instagram fetches media from Fanout's signed links. The publishing limit is read live.
 */
import { z } from "zod";
import type { JsonObject, Tokens } from "../../../shared/domain";
import { defineProvider, ProviderError, type Fetch, type MediaHandle } from "../../provider";
import { ALLOWANCE_REREAD_MS, callGraph, continueContainerPost, GRAPH_VERSION, META_REFRESH_AHEAD_MS, readGraphId, sendGraph, toGraphError, type ContainerPlan } from "../meta/graph";

const HOST = "https://graph.instagram.com";
const API = `${HOST}/${GRAPH_VERSION}`;
const SCOPES = ["instagram_business_basic", "instagram_business_content_publish"];
const PUBLISHING_SOURCE = "https://developers.facebook.com/docs/instagram-platform/content-publishing";
/** https://developers.facebook.com/docs/instagram-platform/content-publishing */
const MAX_CAROUSEL_COUNT = 20;
/** Feed images must be between 4:5 and 1.91:1 (Instagram's media reference). */
const MIN_ASPECT_RATIO = 4 / 5;
const MAX_ASPECT_RATIO = 1.91;
const DEFAULT_TOKEN_LIFETIME_S = 60 * 86_400;

function toTokens(data: JsonObject): Tokens {
  const expiresAt = Date.now() + (Number(data.expires_in) || DEFAULT_TOKEN_LIFETIME_S) * 1000;
  // No refresh token: the login renews itself while valid, so the deadline is its own expiry.
  return { accessToken: String(data.access_token), refreshToken: null, expiresAt, refreshExpiresAt: expiresAt, secret: null };
}

const optionsSchema = z.object({
  coverAtSeconds: z
    .number()
    .min(0)
    .optional()
    .meta({ title: "Reel cover", description: "The second of the video to show as the Reel's cover. Empty: Instagram picks." }),
});
type InstagramOptions = z.infer<typeof optionsSchema>;

/** The containers for a post: one photo, a Reel, or a carousel. */
export function planInstagramPost(caption: string, media: MediaHandle[], options: InstagramOptions): ContainerPlan {
  const withCaption = (body: Record<string, string>) => (caption ? { ...body, caption } : body);
  if (media.length > 1) {
    const children = media.map((m): Record<string, string> => (m.kind === "video" ? { media_type: "VIDEO", video_url: m.url, is_carousel_item: "true" } : { image_url: m.url, is_carousel_item: "true" }));
    return { children, buildMain: (ids) => withCaption({ media_type: "CAROUSEL", children: ids.join(",") }) };
  }
  const only = media[0]!;
  const main: Record<string, string> =
    only.kind === "video"
      ? withCaption({ media_type: "REELS", video_url: only.url, ...(options.coverAtSeconds !== undefined ? { thumb_offset: String(Math.round(options.coverAtSeconds * 1000)) } : {}) })
      : withCaption({ image_url: only.url });
  return { children: [], buildMain: () => main };
}

async function exchangeForLongLived(fetch: Fetch, appSecret: string, shortToken: string): Promise<Tokens> {
  const answer = await sendGraph(fetch, `${HOST}/access_token?grant_type=ig_exchange_token&client_secret=${encodeURIComponent(appSecret)}`, shortToken);
  // Without the exchange the login lasts an hour; carry on with it rather than fail the connect.
  return answer.response.ok && typeof answer.data.access_token === "string" ? toTokens(answer.data) : toTokens({ access_token: shortToken, expires_in: 3600 });
}

export const instagramProvider = defineProvider({
  id: "instagram",
  name: "Instagram",
  icon: "instagram",
  guide: {
    summary: "Posts to a professional (Business or Creator) account through your own Meta app; free.",
    portalUrl: "https://developers.facebook.com/apps",
    docsUrl: "https://developers.facebook.com/docs/instagram-platform",
    estimatedMinutes: 15,
    steps: [
      {
        title: "Make the account professional",
        body: "In the Instagram app, open **Settings › Account type and tools** and switch to a **Business** or **Creator** account. Personal accounts can't post through the API.",
      },
      {
        title: "Create a Meta app for Instagram",
        body: "In **Meta for Developers › My Apps › Create app**, choose the use case **Manage messaging & content on Instagram**. Name it **Fanout**.",
        link: { label: "Open Meta for Developers", url: "https://developers.facebook.com/apps/creation/" },
      },
      {
        title: "Set up Instagram business login",
        body: "Under **Use cases › Instagram API › API setup with Instagram login**, open **Set up Instagram business login** and paste this as the **Redirect URL**.",
        copy: "callbackUrl",
      },
      {
        title: "Add your account as a tester",
        body: "Under **App roles › Roles**, add your Instagram account as an **Instagram Tester**, then accept the invite in Instagram under **Settings › Website permissions › Tester invites**.",
      },
      {
        title: "Copy the app keys",
        body: "On the same API setup page, copy the **Instagram app ID** and **Instagram app secret** (not the Meta app's) into the form below.",
      },
    ],
    testModeNotes: ["An app in Development mode only posts for its testers. That's fine for your own accounts."],
  },
  appFields: [
    { key: "appId", label: "Instagram app ID", help: "Under API setup with Instagram login; not the Meta app ID.", pattern: "^[0-9]{6,}$" },
    { key: "appSecret", label: "Instagram app secret", isSecret: true },
  ],
  connect: {
    kind: "oauth",
    scopes: SCOPES,
    pkce: "none",
    buildAuthorizeUrl({ app, redirectUri, state }) {
      const url = new URL("https://www.instagram.com/oauth/authorize");
      url.search = new URLSearchParams({ client_id: app.appId ?? "", redirect_uri: redirectUri, scope: SCOPES.join(","), response_type: "code", state }).toString();
      return url.toString();
    },
    async exchangeCode({ app, redirectUri, code, fetch }) {
      if (!app.appId || !app.appSecret) throw new ProviderError("Add your Instagram app ID and secret first.");
      const response = await fetch("https://api.instagram.com/oauth/access_token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ client_id: app.appId, client_secret: app.appSecret, grant_type: "authorization_code", redirect_uri: redirectUri, code }),
      });
      const data = (await response.json().catch(() => ({}))) as JsonObject;
      // Instagram answers flat, or as { data: [{ access_token, user_id }] }.
      const row = (Array.isArray(data.data) ? data.data[0] : data) as JsonObject | undefined;
      if (!response.ok || typeof row?.access_token !== "string") throw toGraphError(response.status, data, response, "Instagram sign-in failed");
      const tokens = await exchangeForLongLived(fetch, app.appSecret, row.access_token);
      const me = await callGraph(fetch, `${API}/me?fields=user_id,username,name,profile_picture_url`, tokens.accessToken, "Instagram profile lookup");
      const id = typeof me.user_id === "string" || typeof me.user_id === "number" ? String(me.user_id) : readGraphId(me);
      if (!id) throw new ProviderError("Instagram didn't say which account signed in. Try again.", { isRetryable: true });
      const username = typeof me.username === "string" ? me.username : null;
      return [
        {
          platformUserId: id,
          username,
          displayName: typeof me.name === "string" && me.name ? me.name : username,
          avatarUrl: typeof me.profile_picture_url === "string" ? me.profile_picture_url : null,
          tokens,
          meta: {},
        },
      ];
    },
  },
  // Long-lived logins renew themselves while valid and at least a day old (Instagram business login docs).
  tokenRefresh: {
    refreshAheadMs: META_REFRESH_AHEAD_MS,
    isRenewedInBackground: true,
    canRefresh: () => true,
    async refreshTokens(ctx) {
      const data = await callGraph(ctx.fetch, `${HOST}/refresh_access_token?grant_type=ig_refresh_token`, ctx.account.tokens.accessToken, "Instagram login renewal");
      if (typeof data.access_token !== "string") throw new ProviderError("Instagram didn't renew the login. Reconnect the account.", { needsReconnect: true });
      return toTokens(data);
    },
  },
  content: {
    maxChars: 2200,
    charCount: "graphemes",
    needsMedia: true,
    images: { maxCount: MAX_CAROUSEL_COUNT, types: ["image/jpeg"], maxBytes: 8 * 1024 * 1024 },
    videos: { maxCount: MAX_CAROUSEL_COUNT, types: ["video/mp4", "video/quicktime"], maxBytes: 300 * 1024 * 1024, maxDurationMs: 15 * 60_000 },
    allowsMixedMedia: true,
  },
  // The page gives both 100 and 50 a day; the live limit is read before each post.
  rateLimits: [{ scope: "account", action: "post", limit: 100, windowMs: 86_400_000, window: { kind: "rolling" }, source: PUBLISHING_SOURCE }],
  options: optionsSchema,
  validatePost(post) {
    const problems: string[] = [];
    if (post.media.length > MAX_CAROUSEL_COUNT) problems.push(`Instagram takes at most ${MAX_CAROUSEL_COUNT} files in one post.`);
    for (const image of post.media.filter((m) => m.kind === "image" && m.width && m.height)) {
      const ratio = image.width! / image.height!;
      if (ratio < MIN_ASPECT_RATIO || ratio > MAX_ASPECT_RATIO) {
        problems.push(`Instagram needs images between 4:5 (portrait) and 1.91:1 (landscape); ${image.filename} is ${image.width}×${image.height}. Crop it first.`);
      }
    }
    return problems;
  },
  async readAllowance(ctx) {
    const data = await callGraph(ctx.fetch, `${API}/${ctx.account.platformUserId}/content_publishing_limit?fields=quota_usage,config`, ctx.account.tokens.accessToken, "Instagram limit check");
    const [row] = Array.isArray(data.data) ? (data.data as JsonObject[]) : [];
    const config = (row?.config ?? {}) as JsonObject;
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
        name: "Instagram",
        createUrl: `${userUrl}/media`,
        publishUrl: `${userUrl}/media_publish`,
        buildStatusUrl: (id) => `${API}/${id}?fields=status_code`,
        statusField: "status_code",
        async findPermalink(postId) {
          const data = await callGraph(ctx.fetch, `${API}/${postId}?fields=permalink`, ctx.account.tokens.accessToken, "Instagram link lookup");
          if (typeof data.permalink === "string" && data.permalink.startsWith("https://")) return data.permalink;
          return ctx.account.username ? `https://www.instagram.com/${ctx.account.username}/` : null;
        },
      },
      planInstagramPost(input.text, input.media, input.options),
      input.state,
    );
  },
});
