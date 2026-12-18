// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * TikTok: Direct Post of a video through the user's own TikTok app. The composer follows TikTok's
 * Content Sharing Guidelines: the creator is shown, privacy has no default and is limited to the
 * creator's choices, interactions start off (and stay off where the creator disabled them), and the
 * music-usage consent is shown. https://developers.tiktok.com/doc/content-sharing-guidelines
 */
import { z } from "zod";
import type { JsonObject, Tokens } from "../../../shared/domain";
import { defineProvider, ProviderError, type AppCredentials, type Fetch, type MediaHandle, type ProviderContext, type StepContext, type StepResult } from "../../provider";
import { readRetryAfterMs } from "../http";

const API = "https://open.tiktokapis.com/v2";
const SCOPES = ["user.info.basic", "video.publish", "video.upload"];
const MB = 1024 * 1024;
/** Chunks are 5 to 64 MB; 10 MB keeps one in memory comfortably. https://developers.tiktok.com/doc/content-posting-api-media-transfer-guide */
const CHUNK_BYTES = 10 * MB;
const MAX_CHUNK_COUNT = 1000;
const CHUNKS_PER_STEP = 10;
const STATUS_CHECK_MS = 5000;
/** Ten minutes of status checks. */
const MAX_STATUS_CHECK_COUNT = 120;
const DIRECT_POST_SOURCE = "https://developers.tiktok.com/doc/content-posting-api-reference-direct-post";
const MUSIC_CONSENT_URL = "https://www.tiktok.com/legal/page/global/music-usage-confirmation/en";

export const PRIVACY_LEVELS = ["PUBLIC_TO_EVERYONE", "MUTUAL_FOLLOW_FRIENDS", "FOLLOWER_OF_CREATOR", "SELF_ONLY"] as const;

const optionsSchema = z.object({
  privacyLevel: z.enum(PRIVACY_LEVELS, { error: "Choose who can view the TikTok video." }).meta({
    title: "Who can view this video",
    description: "TikTok requires you to choose; there is no default.",
    "x-labels": { PUBLIC_TO_EVERYONE: "Everyone", MUTUAL_FOLLOW_FRIENDS: "Friends", FOLLOWER_OF_CREATOR: "Followers", SELF_ONLY: "Only me" },
  }),
  allowComment: z.boolean().optional().meta({ title: "Allow comments" }),
  allowDuet: z.boolean().optional().meta({ title: "Allow Duet" }),
  allowStitch: z.boolean().optional().meta({ title: "Allow Stitch" }),
});
type TikTokOptions = z.infer<typeof optionsSchema>;

/** Where an attempt is. */
interface TikTokState extends JsonObject {
  phase: "start" | "upload" | "status";
  publishId: string | null;
  uploadUrl: string | null;
  chunkBytes: number;
  chunkCount: number;
  nextChunk: number;
  checkCount: number;
}

const START: TikTokState = { phase: "start", publishId: null, uploadUrl: null, chunkBytes: 0, chunkCount: 0, nextChunk: 0, checkCount: 0 };

/** How a video is cut: TikTok counts floor(size / chunk) chunks, the last one taking the rest. */
export function planChunks(sizeBytes: number): { chunkBytes: number; chunkCount: number } {
  if (sizeBytes < 2 * CHUNK_BYTES) return { chunkBytes: sizeBytes, chunkCount: 1 };
  let chunkBytes = CHUNK_BYTES;
  while (Math.floor(sizeBytes / chunkBytes) > MAX_CHUNK_COUNT) chunkBytes *= 2;
  return { chunkBytes, chunkCount: Math.floor(sizeBytes / chunkBytes) };
}

/** Video ids are 64-bit: quote long integers so JSON.parse keeps them exact. */
function parseJson(text: string): JsonObject {
  try {
    return text ? (JSON.parse(text.replace(/([:[,]\s*)(-?\d{16,})(?=\s*[,\]}])/g, '$1"$2"')) as JsonObject) : {};
  } catch {
    return {};
  }
}

const FAIL_REASONS: Record<string, string> = {
  picture_size_check_failed: "TikTok refused the video's resolution. Use a vertical video of at least 720×1280.",
  video_size_check_failed: "The video is larger than TikTok accepts.",
  video_duration_check_failed: "The video is longer or shorter than TikTok accepts for this account.",
  video_format_check_failed: "TikTok accepts MP4, MOV and WebM videos.",
  spam: "TikTok flagged this post as spam. Try again later.",
};

/** Maps a TikTok error body to a ProviderError. */
function toProviderError(response: Response, data: JsonObject, what: string): ProviderError {
  const error = (data.error ?? {}) as JsonObject;
  const code = typeof error.code === "string" ? error.code : "";
  const detail = typeof error.message === "string" && error.message ? error.message : `TikTok answered ${response.status}`;
  if (code === "unaudited_client_can_only_post_to_private_accounts") {
    return new ProviderError("Until your TikTok app passes TikTok's audit, it can only post with “Only me”. Choose that, or submit the app for audit.");
  }
  if (code === "access_token_invalid" || code === "access_token_expired" || response.status === 401) return new ProviderError("TikTok refused the login. Reconnect the account.", { needsReconnect: true });
  if (code === "scope_not_authorized" || code === "scope_permission_missed") return new ProviderError("TikTok is missing a permission. Reconnect the account and approve every one.", { needsReconnect: true });
  if (code === "spam_risk_too_many_posts") return new ProviderError("TikTok's daily posting limit for this account is reached. Try again tomorrow.", { isRetryable: true, retryAfterMs: 12 * 3_600_000 });
  if (code === "rate_limit_exceeded" || response.status === 429 || response.status >= 500) {
    return new ProviderError(`${what}: ${detail}`, { isRetryable: true, retryAfterMs: readRetryAfterMs(response) });
  }
  return new ProviderError(`${what}: ${detail}`);
}

async function callTikTok(fetch: Fetch, token: string, path: string, body: JsonObject | undefined, what: string): Promise<JsonObject> {
  const response = await fetch(`${API}${path}`, {
    method: body ? "POST" : "GET",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json; charset=UTF-8" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = parseJson(await response.text());
  const code = ((data.error ?? {}) as JsonObject).code;
  if (!response.ok || (code && code !== "ok")) throw toProviderError(response, data, what);
  return (data.data ?? {}) as JsonObject;
}

// ---------- logins ----------

async function requestTokens(fetch: Fetch, app: AppCredentials, params: Record<string, string>, what: string, previous: Tokens | null): Promise<Tokens> {
  if (!app.clientKey || !app.clientSecret) throw new ProviderError("Add your TikTok client key and secret first.");
  const response = await fetch(`${API}/oauth/token/`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_key: app.clientKey, client_secret: app.clientSecret, ...params }),
  });
  const data = parseJson(await response.text());
  if (!response.ok || typeof data.access_token !== "string") {
    const reason = String(data.error_description ?? data.error ?? response.status);
    if (response.status === 429 || response.status >= 500) throw new ProviderError(`${what}: ${reason}`, { isRetryable: true });
    throw new ProviderError(`${what}: ${reason}`, { needsReconnect: true });
  }
  const now = Date.now();
  return {
    accessToken: data.access_token,
    refreshToken: typeof data.refresh_token === "string" ? data.refresh_token : (previous?.refreshToken ?? null),
    expiresAt: now + (Number(data.expires_in) || 86_400) * 1000,
    refreshExpiresAt: typeof data.refresh_expires_in === "number" ? now + data.refresh_expires_in * 1000 : (previous?.refreshExpiresAt ?? null),
    secret: null,
  };
}

// ---------- publishing ----------

/** The creator's current settings: who may view, which interactions they allow, the longest video. */
interface CreatorInfo {
  nickname: string;
  privacyLevels: string[];
  disabledOptions: string[];
  maxVideoDurationMs: number | null;
}

async function readCreatorInfo(ctx: ProviderContext): Promise<CreatorInfo> {
  const data = await callTikTok(ctx.fetch, ctx.account.tokens.accessToken, "/post/publish/creator_info/query/", {}, "TikTok creator check");
  const disabledOptions = [
    ...(data.comment_disabled === true ? ["allowComment"] : []),
    ...(data.duet_disabled === true ? ["allowDuet"] : []),
    ...(data.stitch_disabled === true ? ["allowStitch"] : []),
  ];
  const seconds = Number(data.max_video_post_duration_sec);
  return {
    nickname: typeof data.creator_nickname === "string" ? data.creator_nickname : (ctx.account.displayName ?? ctx.account.label),
    privacyLevels: Array.isArray(data.privacy_level_options) ? data.privacy_level_options.filter((level): level is string => typeof level === "string") : [...PRIVACY_LEVELS],
    disabledOptions,
    maxVideoDurationMs: Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : null,
  };
}

/** Checks the post against the creator's settings and starts the upload, once. */
async function startUpload(ctx: StepContext, text: string, video: MediaHandle, options: TikTokOptions): Promise<StepResult> {
  const creator = await readCreatorInfo(ctx);
  if (!creator.privacyLevels.includes(options.privacyLevel)) {
    throw new ProviderError(`This TikTok account can't post with that privacy choice now. It allows: ${creator.privacyLevels.join(", ")}. Edit the post and choose again.`);
  }
  if (creator.maxVideoDurationMs !== null && video.durationMs !== null && video.durationMs > creator.maxVideoDurationMs) {
    throw new ProviderError(`This TikTok account takes videos up to ${Math.floor(creator.maxVideoDurationMs / 1000)} seconds.`);
  }
  const { chunkBytes, chunkCount } = planChunks(video.sizeBytes);
  const isAllowed = (key: "allowComment" | "allowDuet" | "allowStitch") => options[key] === true && !creator.disabledOptions.includes(key);
  // Repeating init would only make an unused upload, but runOnce keeps the one the state goes on with.
  const started = await ctx.runOnce("init", async () => {
    const data = await callTikTok(
      ctx.fetch,
      ctx.account.tokens.accessToken,
      "/post/publish/video/init/",
      {
        post_info: {
          title: text,
          privacy_level: options.privacyLevel,
          disable_comment: !isAllowed("allowComment"),
          disable_duet: !isAllowed("allowDuet"),
          disable_stitch: !isAllowed("allowStitch"),
        },
        source_info: { source: "FILE_UPLOAD", video_size: video.sizeBytes, chunk_size: chunkBytes, total_chunk_count: chunkCount },
      },
      "TikTok refused the video",
    );
    if (typeof data.publish_id !== "string" || typeof data.upload_url !== "string") throw new ProviderError("TikTok didn't return an upload address.", { isRetryable: true });
    return { publishId: data.publish_id, uploadUrl: data.upload_url };
  });
  return { kind: "wait", afterMs: 0, state: { ...START, phase: "upload", ...started, chunkBytes, chunkCount }, spent: {} };
}

async function uploadChunks(ctx: StepContext, video: MediaHandle, state: TikTokState): Promise<StepResult> {
  let nextChunk = state.nextChunk;
  for (const stop = Math.min(state.chunkCount, nextChunk + CHUNKS_PER_STEP); nextChunk < stop; nextChunk++) {
    const start = nextChunk * state.chunkBytes;
    const end = nextChunk === state.chunkCount - 1 ? video.sizeBytes - 1 : start + state.chunkBytes - 1;
    const bytes = await new Response(await video.open({ offset: start, length: end - start + 1 })).arrayBuffer();
    const response = await ctx.fetch(state.uploadUrl!, { method: "PUT", headers: { "content-type": video.type, "content-range": `bytes ${start}-${end}/${video.sizeBytes}` }, body: bytes });
    if (!response.ok) {
      const what = "TikTok upload";
      // Saved progress is kept: the automatic retry continues from this chunk.
      if (response.status === 429 || response.status >= 500) throw new ProviderError(`${what}: TikTok answered ${response.status}`, { isRetryable: true, retryAfterMs: readRetryAfterMs(response) });
      throw new ProviderError(`${what}: TikTok refused a part of the video (${response.status}).`);
    }
  }
  if (nextChunk < state.chunkCount) return { kind: "wait", afterMs: 0, state: { ...state, nextChunk }, spent: {} };
  return { kind: "wait", afterMs: STATUS_CHECK_MS, state: { ...state, nextChunk, phase: "status" }, spent: {} };
}

/** Once every chunk is in, TikTok publishes by itself: only its answer ends the attempt. */
async function checkStatus(ctx: StepContext, state: TikTokState): Promise<StepResult> {
  const keepChecking = (): StepResult => {
    if (state.checkCount >= MAX_STATUS_CHECK_COUNT) {
      throw new ProviderError("TikTok was still processing the video after ten minutes. Check the profile before you retry: it may still appear.");
    }
    return { kind: "wait", afterMs: STATUS_CHECK_MS, state: { ...state, checkCount: state.checkCount + 1 }, spent: {} };
  };
  let data: JsonObject;
  try {
    data = await callTikTok(ctx.fetch, ctx.account.tokens.accessToken, "/post/publish/status/fetch/", { publish_id: state.publishId }, "TikTok status");
  } catch (error) {
    // TikTok may be publishing: a dead login is the only reason to stop asking.
    if (error instanceof ProviderError && error.needsReconnect) throw error;
    return keepChecking();
  }
  if (data.status === "FAILED") {
    const reason = typeof data.fail_reason === "string" ? data.fail_reason : "";
    throw new ProviderError(FAIL_REASONS[reason] ?? `TikTok couldn't publish the video${reason ? `: ${reason.replace(/_/g, " ")}` : "."}`);
  }
  if (data.status !== "PUBLISH_COMPLETE") return keepChecking();
  const ids = data.publicaly_available_post_id;
  const id = Array.isArray(ids) ? ids[0] : ids;
  const videoId = typeof id === "string" && /^\d{10,}$/.test(id) ? id : null;
  // A video only its creator can see has no public id.
  return { kind: "done", platformPostId: videoId ?? `publish:${state.publishId}`, url: videoId ? `https://www.tiktok.com/@${ctx.account.username ?? ""}/video/${videoId}` : null, spent: {} };
}

export const tiktokProvider = defineProvider({
  id: "tiktok",
  name: "TikTok",
  icon: "tiktok",
  guide: {
    summary: "Posts videos through your own TikTok app with the Content Posting API; free.",
    portalUrl: "https://developers.tiktok.com/apps",
    docsUrl: "https://developers.tiktok.com/doc/content-posting-api-get-started",
    estimatedMinutes: 20,
    steps: [
      {
        title: "Create a TikTok app",
        body: "Sign in to **TikTok for Developers**, open **Manage apps › Connect an app**, and fill in the app's details. Use your Fanout address for the website and policy links.",
        link: { label: "Open TikTok for Developers", url: "https://developers.tiktok.com/apps" },
      },
      {
        title: "Add the products",
        body: "Add **Login Kit** and **Content Posting API**. In Content Posting API, turn on **Direct Post**. Request the scopes **user.info.basic**, **video.upload** and **video.publish**.",
      },
      {
        title: "Add the redirect URI",
        body: "Under **Login Kit › Redirect URI**, add this address.",
        copy: "callbackUrl",
      },
      {
        title: "Copy the keys",
        body: "On the app's page, copy the **Client key** and **Client secret** into the form below. Then submit the app for review; you can connect accounts in **Sandbox** meanwhile.",
      },
    ],
    testModeNotes: [
      "Until TikTok audits your app, videos are visible only to their creator (“Only me”), whatever you choose. Audit takes a few days to weeks.",
      "TikTok photo posts aren't supported: TikTok only fetches photos from a domain you've verified with it.",
    ],
  },
  appFields: [
    { key: "clientKey", label: "Client key", help: "On the app's page in TikTok for Developers.", pattern: "^[A-Za-z0-9]{10,}$" },
    { key: "clientSecret", label: "Client secret", isSecret: true },
  ],
  connect: {
    kind: "oauth",
    scopes: SCOPES,
    // TikTok checks the challenge as the hex SHA-256 of the verifier.
    pkce: "s256_hex",
    buildAuthorizeUrl({ app, redirectUri, state, codeChallenge }) {
      const url = new URL("https://www.tiktok.com/v2/auth/authorize/");
      url.search = new URLSearchParams({
        client_key: app.clientKey ?? "",
        scope: SCOPES.join(","),
        response_type: "code",
        redirect_uri: redirectUri,
        state,
        code_challenge: codeChallenge ?? "",
        code_challenge_method: "S256",
      }).toString();
      return url.toString();
    },
    async exchangeCode({ app, redirectUri, code, codeVerifier, fetch }) {
      const tokens = await requestTokens(fetch, app, { code, grant_type: "authorization_code", redirect_uri: redirectUri, code_verifier: codeVerifier ?? "" }, "TikTok sign-in failed", null);
      const data = await callTikTok(fetch, tokens.accessToken, "/user/info/?fields=open_id,avatar_url,display_name,username", undefined, "TikTok profile lookup");
      const user = (data.user ?? {}) as JsonObject;
      if (typeof user.open_id !== "string") throw new ProviderError("TikTok didn't say which account signed in. Try again.", { isRetryable: true });
      return [
        {
          platformUserId: user.open_id,
          username: typeof user.username === "string" ? user.username : null,
          displayName: typeof user.display_name === "string" ? user.display_name : null,
          avatarUrl: typeof user.avatar_url === "string" ? user.avatar_url : null,
          tokens,
          meta: {},
        },
      ];
    },
  },
  // Logins last a day; the refresh token a year, renewed with each refresh.
  tokenRefresh: {
    refreshAheadMs: 60 * 60_000,
    isRenewedInBackground: false,
    canRefresh: (tokens) => tokens.refreshToken !== null,
    refreshTokens: (ctx) =>
      requestTokens(ctx.fetch, ctx.app, { grant_type: "refresh_token", refresh_token: ctx.account.tokens.refreshToken ?? "" }, "TikTok login renewal failed", ctx.account.tokens),
  },
  content: {
    maxChars: 2200,
    charCount: "graphemes",
    needsMedia: true,
    images: { maxCount: 0, types: [] },
    // https://developers.tiktok.com/doc/content-posting-api-media-transfer-guide
    videos: { maxCount: 1, types: ["video/mp4", "video/quicktime", "video/webm"], maxBytes: 4 * 1024 * MB, maxDurationMs: 10 * 60_000 },
    allowsMixedMedia: false,
  },
  rateLimits: [
    // Direct Post init: 6 requests a minute per user.
    { scope: "account", action: "post", limit: 6, windowMs: 60_000, window: { kind: "rolling" }, source: DIRECT_POST_SOURCE },
    // TikTok caps posts per creator a day (around 15) and answers spam_risk_too_many_posts beyond.
    { scope: "account", action: "post", limit: 15, windowMs: 86_400_000, window: { kind: "rolling" }, source: DIRECT_POST_SOURCE },
  ],
  options: optionsSchema,
  async loadComposerHints(ctx) {
    const creator = await readCreatorInfo(ctx);
    return {
      notices: [
        `Posting as **${creator.nickname}**.`,
        `By posting, you agree to TikTok's [Music Usage Confirmation](${MUSIC_CONSENT_URL}).`,
        "If your TikTok app hasn't passed TikTok's audit yet, the video is visible only to you, whatever you choose.",
      ],
      choicesByOption: { privacyLevel: creator.privacyLevels },
      disabledOptions: creator.disabledOptions,
      maxVideoDurationMs: creator.maxVideoDurationMs,
    };
  },
  validatePost(post) {
    return post.media.some((m) => m.kind === "video") ? [] : ["TikTok needs a video."];
  },
  async publish(ctx, input) {
    const state = { ...START, ...input.state } as TikTokState;
    const video = input.media.find((m) => m.kind === "video");
    if (!video) throw new ProviderError("TikTok needs a video.");
    if (state.phase === "start") return startUpload(ctx, input.text, video, input.options);
    if (state.phase === "upload") return uploadChunks(ctx, video, state);
    return checkStatus(ctx, state);
  },
});
