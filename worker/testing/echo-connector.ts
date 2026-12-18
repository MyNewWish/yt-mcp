// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * A complete Connector for an imaginary network, proving the interface is all a new network needs.
 * It uses every optional part: login refresh, a live allowance, composer hints, a cost estimate,
 * extra validation and a multi-Step media upload that saves its progress between Steps.
 */
import { z } from "zod";
import { defineConnector, ConnectorError } from "../connector";

/** The imaginary network's API. */
export const ECHO_API = "https://api.echo.example";

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

/** A Connector for the imaginary "Echo" network. */
export const echoConnector = defineConnector({
  id: "echo",
  name: "Echo",
  icon: "echo",
  guide: {
    summary: "Posts to Echo through your own Echo developer app.",
    portalUrl: "https://developers.echo.example/apps",
    docsUrl: "https://developers.echo.example/docs",
    estimatedMinutes: 5,
    steps: [
      { title: "Create an app", body: "Open the portal and click **New app**.", link: { label: "Echo portal", url: "https://developers.echo.example/apps" } },
      { title: "Add the callback URL", body: "Paste this under **Redirect URIs**.", copy: "callbackUrl" },
      { title: "Copy the keys", body: "Paste the **Client ID** and **Client Secret** below." },
    ],
    testModeNotes: ["Only you can post until Echo reviews the app."],
  },
  appFields: [
    { key: "clientId", label: "Client ID" },
    { key: "clientSecret", label: "Client Secret", isSecret: true },
  ],
  connect: {
    kind: "oauth",
    scopes: ["post.write", "offline"],
    pkce: "s256",
    buildAuthorizeUrl: ({ app, redirectUri, state, codeChallenge }) =>
      `${ECHO_API}/authorize?${new URLSearchParams({ client_id: app.clientId ?? "", redirect_uri: redirectUri, state, code_challenge: codeChallenge ?? "" })}`,
    async exchangeCode({ code, fetch }) {
      const res = await fetch(`${ECHO_API}/token`, { method: "POST", body: new URLSearchParams({ code }) });
      const t = (await res.json()) as { access_token: string; refresh_token: string; user_id: string; name: string };
      return [
        {
          platformUserId: t.user_id,
          username: t.name,
          displayName: t.name,
          avatarUrl: null,
          tokens: { accessToken: t.access_token, refreshToken: t.refresh_token, expiresAt: null, refreshExpiresAt: null, secret: null },
          meta: {},
        },
      ];
    },
  },
  tokenRefresh: {
    refreshAheadMs: 5 * 60_000,
    isRenewedInBackground: false,
    canRefresh: (tokens) => tokens.refreshToken !== null,
    async refreshTokens({ account, fetch }) {
      const res = await fetch(`${ECHO_API}/token`, { method: "POST", body: new URLSearchParams({ refresh_token: account.tokens.refreshToken ?? "" }) });
      if (!res.ok) throw new ConnectorError("Echo refused the refresh. Reconnect the account.", { needsReconnect: true });
      const t = (await res.json()) as { access_token: string; refresh_token: string; expires_in: number };
      return { accessToken: t.access_token, refreshToken: t.refresh_token, expiresAt: Date.now() + t.expires_in * 1000, refreshExpiresAt: null, secret: null };
    },
  },
  content: {
    maxChars: 500,
    charCount: "graphemes",
    needsMedia: false,
    images: { maxCount: 4, types: ["image/jpeg", "image/png"], maxBytes: 5 * 1024 * 1024 },
    videos: { maxCount: 0, types: [] },
    allowsMixedMedia: false,
  },
  rateLimits: [
    { scope: "account", action: "post", limit: 50, windowMs: 86_400_000, window: { kind: "rolling" }, source: "https://developers.echo.example/limits" },
    { scope: "app", action: "quota_unit", limit: 1_000, windowMs: 86_400_000, window: { kind: "fixed", resetsAt: "utc_midnight" }, source: "https://developers.echo.example/limits" },
  ],
  options: z.object({
    // The network requires the user to choose: no default, so the composer never pre-fills it.
    audience: z.enum(["public", "followers"]).meta({ title: "Who can see it" }),
    tags: z.array(z.string().max(30)).max(5).default([]).meta({ title: "Tags" }),
  }),
  async readAllowance({ account, fetch }) {
    const res = await fetch(`${ECHO_API}/me/limits`, { headers: auth(account.tokens.accessToken) });
    const l = (await res.json()) as { posts_left: number; posts_max: number; resets: number };
    return [{ action: "post", limit: l.posts_max, remainingCount: l.posts_left, resetAt: l.resets }];
  },
  async loadComposerHints({ account }) {
    return { notices: [`Posting as @${account.username ?? "unknown"}`], choicesByOption: { audience: ["public", "followers"] }, disabledOptions: [], maxVideoDurationMs: null };
  },
  // Each image upload costs 10 quota units on top of the post.
  estimateCost: (post) => ({ post: 1, quota_unit: post.media.length * 10 }),
  validatePost: (post) => (post.options.tags.some((t) => post.text.includes(`#${t}`)) ? ["A tag is already in the text as a hashtag."] : []),
  async publish(ctx, input) {
    const headers = { ...auth(ctx.account.tokens.accessToken), "content-type": "application/json" };
    const uploaded = (input.state.uploaded as string[] | undefined) ?? [];
    const next = input.media[uploaded.length];
    // One image per Step, so a big post never runs into the per-Step limits.
    if (next) {
      const res = await ctx.fetch(`${ECHO_API}/media`, { method: "POST", headers: auth(ctx.account.tokens.accessToken), body: await new Response(await next.open()).arrayBuffer() });
      if (!res.ok) return { kind: "error", message: `Echo media upload returned ${res.status}`, isRetryable: res.status >= 500, needsReconnect: false, retryAfterMs: null, spent: {} };
      const { media_id } = (await res.json()) as { media_id: string };
      return { kind: "wait", afterMs: 1000, state: { uploaded: [...uploaded, media_id] }, spent: { quota_unit: 10 } };
    }
    const res = await ctx.fetch(`${ECHO_API}/posts`, {
      method: "POST",
      headers,
      body: JSON.stringify({ text: input.text, audience: input.options.audience, tags: input.options.tags, media_ids: uploaded }),
    });
    if (res.status === 429)
      return { kind: "error", message: "Echo rate limit", isRetryable: true, needsReconnect: false, retryAfterMs: Number(res.headers.get("retry-after") ?? 60) * 1000, spent: {} };
    if (res.status === 401) throw new ConnectorError("Echo login expired.", { needsReconnect: true });
    if (!res.ok) return { kind: "error", message: `Echo returned ${res.status}`, isRetryable: res.status >= 500, needsReconnect: false, retryAfterMs: null, spent: {} };
    const { id } = (await res.json()) as { id: string };
    return { kind: "done", platformPostId: id, url: `https://echo.example/p/${id}`, spent: { post: 1 } };
  },
});
