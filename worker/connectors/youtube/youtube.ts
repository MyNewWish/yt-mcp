// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * YouTube: uploads to the channels a Google sign-in manages, through the user's own Google Cloud app.
 * The video goes up with the resumable protocol in chunks across Steps; each Step first asks how much
 * YouTube has, so an interruption resumes where it stopped and a repeated Step never sends twice. An
 * optional custom thumbnail follows once the video is processed.
 */
import { youtube, type youtube_v3 } from "@googleapis/youtube";
import { CodeChallengeMethod, OAuth2Client, type Credentials } from "google-auth-library";
import { z } from "zod";
import type { JsonObject, Tokens } from "../../../shared/domain";
import { defineConnector, ConnectorError, type AppCredentials, type Fetch, type MediaHandle, type StepContext, type StepResult } from "../../connector";
import { readRetryAfterMs } from "../http";
import { createGoogleClient, readGoogleAnswer } from "./google-client";

const API = "https://www.googleapis.com/youtube/v3";
const UPLOAD_API = "https://www.googleapis.com/upload/youtube/v3";
const SCOPES = ["https://www.googleapis.com/auth/youtube.upload", "https://www.googleapis.com/auth/youtube.readonly"];
/** Chunks must be multiples of 256 KB: https://developers.google.com/youtube/v3/guides/using_resumable_upload_protocol */
const CHUNK_BYTES = 32 * 256 * 1024;
const CHUNKS_PER_STEP = 4;
const PROCESSING_CHECK_MS = 15_000;
const MAX_PROCESSING_CHECK_COUNT = 40;
/** A refresh token of an app in Testing lasts 7 days: https://developers.google.com/identity/protocols/oauth2 */
const TESTING_LOGIN_MS = 7 * 86_400_000;
const QUOTA_SOURCE = "https://developers.google.com/youtube/v3/determine_quota_cost";
/** Quota units: thumbnails.set 50, videos.list 1 (same page). */
const THUMBNAIL_UNITS = 50;
const CHECK_UNITS = 1;

/** YouTube's categories, as shown in YouTube Studio (US ids). */
const CATEGORIES = {
  "22": "People & Blogs",
  "1": "Film & Animation",
  "2": "Autos & Vehicles",
  "10": "Music",
  "15": "Pets & Animals",
  "17": "Sports",
  "19": "Travel & Events",
  "20": "Gaming",
  "23": "Comedy",
  "24": "Entertainment",
  "25": "News & Politics",
  "26": "Howto & Style",
  "27": "Education",
  "28": "Science & Technology",
} as const;
const CATEGORY_IDS = Object.keys(CATEGORIES) as [keyof typeof CATEGORIES, ...(keyof typeof CATEGORIES)[]];

const optionsSchema = z.object({
  title: z
    .string({ error: "Give the YouTube video a title." })
    .trim()
    .min(1, "Give the YouTube video a title.")
    .max(100, "YouTube titles are at most 100 characters.")
    .refine((title) => !/[<>]/.test(title), "YouTube titles can't contain < or >.")
    .meta({ title: "Title", description: "Up to 100 characters. The post's text becomes the description." }),
  privacy: z.enum(["public", "unlisted", "private"]).default("public").meta({ title: "Visibility", "x-labels": { public: "Public", unlisted: "Unlisted", private: "Private" } }),
  isMadeForKids: z.boolean().default(false).meta({ title: "Made for kids", description: "YouTube requires you to say whether the video is made for children." }),
  tags: z
    .string()
    .max(500, "YouTube allows 500 characters of tags in all.")
    .optional()
    .meta({ title: "Tags", description: "Separated by commas." }),
  categoryId: z.enum(CATEGORY_IDS).optional().meta({ title: "Category", "x-labels": CATEGORIES }),
  thumbnailMediaId: z
    .string()
    .optional()
    .meta({ title: "Custom thumbnail", description: "A JPEG or PNG, ideally 1280×720. Uses 50 of the day's 10,000 YouTube quota units.", "x-media": "image" }),
});
type YouTubeOptions = z.infer<typeof optionsSchema>;

/** Where an attempt is. */
interface YouTubeState extends JsonObject {
  phase: "upload" | "processing" | "thumbnail";
  /** Upload sessions started; a new one when the last expired. */
  sessionCount: number;
  sessionUrl: string | null;
  videoId: string | null;
  checkCount: number;
}

const START: YouTubeState = { phase: "upload", sessionCount: 0, sessionUrl: null, videoId: null, checkCount: 0 };

// ---------- errors and calls ----------

/** Maps a failed Google answer to a ConnectorError. */
function toConnectorError(response: Response, data: JsonObject, what: string): ConnectorError {
  const error = (data.error && typeof data.error === "object" ? data.error : {}) as JsonObject;
  const reason = String(((Array.isArray(error.errors) ? error.errors[0] : {}) as JsonObject)?.reason ?? "");
  const detail = typeof error.message === "string" ? error.message : typeof data.error_description === "string" ? data.error_description : `YouTube answered ${response.status}`;
  if (response.status === 401 || data.error === "invalid_grant") return new ConnectorError("YouTube refused the login. Reconnect the channel.", { needsReconnect: true });
  if (reason === "quotaExceeded" || reason === "uploadLimitExceeded") {
    return new ConnectorError(`YouTube's daily quota for your Google Cloud project is used up; it resets at midnight Pacific time. (${detail})`, { isRetryable: true, retryAfterMs: 6 * 3_600_000 });
  }
  if (response.status === 429 || response.status >= 500 || reason === "rateLimitExceeded") return new ConnectorError(`${what}: ${detail}`, { isRetryable: true, retryAfterMs: readRetryAfterMs(response) });
  return new ConnectorError(`${what}: ${detail}`);
}

async function readJson(response: Response): Promise<JsonObject> {
  return (await response.json().catch(() => ({}))) as JsonObject;
}

/** Runs a call of Google's libraries; a failed answer becomes a ConnectorError, an unreachable Google stays as thrown (retryable). */
async function callLibrary<T>(what: string, call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    const answer = readGoogleAnswer(error);
    throw answer ? toConnectorError(answer.response, answer.data, what) : error;
  }
}

/** The YouTube API as one Channel's login: every call goes through `fetch`. */
function openYouTube(fetch: Fetch, app: AppCredentials, accessToken: string): youtube_v3.Youtube {
  const auth = createGoogleClient({ clientId: app.clientId ?? "", clientSecret: app.clientSecret ?? "", fetch });
  // Only the access token: with the refresh token the library would renew by itself, and the new login would be lost.
  auth.setCredentials({ access_token: accessToken });
  return youtube({ version: "v3", auth });
}

async function callGoogle(fetch: Fetch, url: string, token: string, what: string): Promise<JsonObject> {
  const response = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
  const data = await readJson(response);
  if (!response.ok) throw toConnectorError(response, data, what);
  return data;
}

// ---------- logins ----------

function isTesting(app: AppCredentials): boolean {
  return (app.publishingStatus ?? "testing").trim().toLowerCase() !== "in production";
}

/** Asks Google's OAuth client for tokens: a refusal needs a reconnect, a busy Google a retry. */
async function requestTokens(fetch: Fetch, app: AppCredentials, what: string, previous: Tokens | null, request: (client: OAuth2Client) => Promise<Credentials>): Promise<Tokens> {
  if (!app.clientId || !app.clientSecret) throw new ConnectorError("Add your Google client ID and secret first.");
  let credentials: Credentials;
  try {
    credentials = await request(createGoogleClient({ clientId: app.clientId, clientSecret: app.clientSecret, fetch }));
  } catch (error) {
    const answer = readGoogleAnswer(error);
    if (!answer) throw error;
    const { response, data } = answer;
    if (response.status === 429 || response.status >= 500) throw new ConnectorError(`${what}: Google answered ${response.status}`, { isRetryable: true });
    throw new ConnectorError(`${what}: ${String(data.error_description ?? data.error ?? response.status)}`, { needsReconnect: true });
  }
  if (!credentials.access_token) throw new ConnectorError(`${what}: Google returned no access token`, { needsReconnect: true });
  const now = Date.now();
  return {
    accessToken: credentials.access_token,
    refreshToken: credentials.refresh_token ?? previous?.refreshToken ?? null,
    expiresAt: credentials.expiry_date ?? now + 3_600_000,
    // In Testing the refresh token dies 7 days after sign-in, however often it's used.
    refreshExpiresAt: previous ? previous.refreshExpiresAt : isTesting(app) ? now + TESTING_LOGIN_MS : null,
    secret: null,
  };
}

// ---------- the upload ----------

/** Asks YouTube how much of the upload it has: the next byte to send, or the finished video. */
async function readUploadProgress(ctx: StepContext, sessionUrl: string, sizeBytes: number): Promise<{ nextByte: number } | { videoId: string } | "expired"> {
  const response = await ctx.fetch(sessionUrl, { method: "PUT", headers: { authorization: `Bearer ${ctx.channel.tokens.accessToken}`, "content-range": `bytes */${sizeBytes}` } });
  if (response.status === 200 || response.status === 201) {
    const data = await readJson(response);
    if (typeof data.id === "string") return { videoId: data.id };
  }
  if (response.status === 308) {
    const range = /bytes=0-(\d+)/.exec(response.headers.get("range") ?? "");
    return { nextByte: range ? Number(range[1]) + 1 : 0 };
  }
  if (response.status === 404 || response.status === 410) return "expired";
  throw toConnectorError(response, await readJson(response), "YouTube upload");
}

/** Starts an upload session, once per session number: the video's details go with it. */
function startSession(ctx: StepContext, video: MediaHandle, description: string, options: YouTubeOptions, sessionCount: number): Promise<string> {
  return ctx.runOnce(`session-${sessionCount}`, async () => {
    const tags = options.tags?.split(",").map((tag) => tag.trim()).filter(Boolean);
    const response = await ctx.fetch(`${UPLOAD_API}/videos?uploadType=resumable&part=snippet,status`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${ctx.channel.tokens.accessToken}`,
        "content-type": "application/json; charset=UTF-8",
        "x-upload-content-length": String(video.sizeBytes),
        "x-upload-content-type": video.type,
      },
      body: JSON.stringify({
        snippet: { title: options.title, description, ...(tags?.length ? { tags } : {}), categoryId: options.categoryId ?? "22" },
        status: { privacyStatus: options.privacy, selfDeclaredMadeForKids: options.isMadeForKids },
      }),
    });
    const location = response.headers.get("location");
    // An unused session uploads nothing, so a failed start is safe to repeat.
    if (!response.ok || !location) throw toConnectorError(response, await readJson(response), "YouTube refused the video");
    return location;
  });
}

async function continueUpload(ctx: StepContext, video: MediaHandle, description: string, options: YouTubeOptions, state: YouTubeState): Promise<StepResult> {
  const wait = (afterMs: number, next: Partial<YouTubeState>): StepResult => ({ kind: "wait", afterMs, state: { ...state, ...next } as YouTubeState, spent: {} });
  if (!state.sessionUrl) {
    // The upload counts against the project's daily uploads once its session starts.
    return { ...wait(0, { sessionUrl: await startSession(ctx, video, description, options, state.sessionCount + 1), sessionCount: state.sessionCount + 1 }), spent: { upload: 1 } };
  }
  const progress = await readUploadProgress(ctx, state.sessionUrl, video.sizeBytes);
  // Sessions last a limited time; an expired one starts over.
  if (progress === "expired") return wait(0, { sessionUrl: null });
  if ("videoId" in progress) return finishUpload(ctx, options, state, progress.videoId);

  let nextByte = progress.nextByte;
  for (let chunk = 0; chunk < CHUNKS_PER_STEP && nextByte < video.sizeBytes; chunk++) {
    const end = Math.min(nextByte + CHUNK_BYTES, video.sizeBytes) - 1;
    const bytes = await new Response(await video.open({ offset: nextByte, length: end - nextByte + 1 })).arrayBuffer();
    const response = await ctx.fetch(state.sessionUrl, {
      method: "PUT",
      headers: { authorization: `Bearer ${ctx.channel.tokens.accessToken}`, "content-type": video.type, "content-range": `bytes ${nextByte}-${end}/${video.sizeBytes}` },
      body: bytes,
    });
    if (response.status === 200 || response.status === 201) {
      const data = await readJson(response);
      if (typeof data.id !== "string") throw new ConnectorError("YouTube didn't say which video it made.", { isRetryable: true });
      return finishUpload(ctx, options, state, data.id);
    }
    if (response.status === 404 || response.status === 410) return wait(0, { sessionUrl: null });
    // The next Step asks again how much arrived, so an interruption resumes rather than restarts.
    if (response.status !== 308) throw toConnectorError(response, await readJson(response), "YouTube upload");
    const range = /bytes=0-(\d+)/.exec(response.headers.get("range") ?? "");
    nextByte = range ? Number(range[1]) + 1 : nextByte;
  }
  return wait(0, {});
}

/** The video is up: done, or on to the custom thumbnail. */
function finishUpload(ctx: StepContext, options: YouTubeOptions, state: YouTubeState, videoId: string): StepResult {
  if (options.thumbnailMediaId) return { kind: "wait", afterMs: PROCESSING_CHECK_MS, state: { ...state, phase: "processing", videoId, checkCount: 0 }, spent: {} };
  return buildDone(videoId);
}

function buildDone(videoId: string, spent: StepResult["spent"] = {}): StepResult {
  return { kind: "done", platformPostId: videoId, url: `https://www.youtube.com/watch?v=${videoId}`, spent };
}

/** Waits for processing (YouTube needs it for Shorts), then sets the thumbnail. A refused thumbnail leaves the video up. */
async function continueThumbnail(ctx: StepContext, state: YouTubeState, thumbnail: MediaHandle | undefined): Promise<StepResult> {
  const videoId = state.videoId!;
  if (!thumbnail) return buildDone(videoId);
  if (state.phase === "processing") {
    const data = await callGoogle(ctx.fetch, `${API}/videos?part=processingDetails&id=${encodeURIComponent(videoId)}`, ctx.channel.tokens.accessToken, "YouTube processing check");
    const [item] = Array.isArray(data.items) ? (data.items as JsonObject[]) : [];
    const status = ((item?.processingDetails ?? {}) as JsonObject).processingStatus;
    const isWaiting = status !== "succeeded" && status !== "failed" && status !== "terminated" && state.checkCount < MAX_PROCESSING_CHECK_COUNT;
    if (isWaiting) return { kind: "wait", afterMs: PROCESSING_CHECK_MS, state: { ...state, checkCount: state.checkCount + 1 }, spent: { quota_unit: CHECK_UNITS } };
    return { kind: "wait", afterMs: 0, state: { ...state, phase: "thumbnail" }, spent: { quota_unit: CHECK_UNITS } };
  }
  const response = await ctx.fetch(`${UPLOAD_API}/thumbnails/set?videoId=${encodeURIComponent(videoId)}`, {
    method: "POST",
    headers: { authorization: `Bearer ${ctx.channel.tokens.accessToken}`, "content-type": thumbnail.type },
    body: await new Response(await thumbnail.open()).arrayBuffer(),
  });
  if (!response.ok) {
    const error = toConnectorError(response, await readJson(response), "YouTube thumbnail");
    if (error.isRetryable || error.needsReconnect) throw error;
    // The video is published; a thumbnail YouTube won't take (an unverified channel) doesn't undo that.
    console.warn(`YouTube video ${videoId} kept its own thumbnail: ${error.message}`);
  }
  return buildDone(videoId, { quota_unit: THUMBNAIL_UNITS });
}

export const youtubeConnector = defineConnector({
  id: "youtube",
  name: "YouTube",
  icon: "youtube",
  guide: {
    summary: "Uploads videos to your channels through your own Google Cloud app; free within YouTube's daily quota.",
    portalUrl: "https://console.cloud.google.com",
    docsUrl: "https://developers.google.com/youtube/v3/guides/uploading_a_video",
    estimatedMinutes: 20,
    steps: [
      {
        title: "Create a Google Cloud project",
        body: "In the **Google Cloud console**, create a project named **yt-mcp**, then open **APIs & Services › Library** and enable the **YouTube Data API v3**.",
        link: { label: "Open the Google Cloud console", url: "https://console.cloud.google.com/projectcreate" },
      },
      {
        title: "Set up the consent screen",
        body: "Open **Google Auth Platform › Branding** and fill in the app name and your email. Under **Audience**, choose **External** and add your Google account as a **test user**.",
      },
      {
        title: "Testing or In production",
        body: "In **Testing**, only test users can connect and YouTube logins **expire after 7 days**: yt-mcp warns you and you reconnect in one click. Choose **Publish app** (In production) to keep logins: Google then shows an **unverified app** warning when you connect, which you can pass by choosing *Advanced › Go to yt-mcp*. Write which one you chose below.",
      },
      {
        title: "Create the OAuth client",
        body: "Open **Clients › Create client**, choose **Web application**, and add this **Authorized redirect URI**. Copy the **Client ID** and **Client secret** into the form below.",
        copy: "callbackUrl",
      },
    ],
    testModeNotes: [
      "In Testing, YouTube logins expire after 7 days; yt-mcp warns you a day ahead and you reconnect.",
      "Uploads count against your project's daily quota: 100 uploads, and 10,000 units for everything else (a custom thumbnail uses 50). It resets at midnight Pacific time.",
    ],
  },
  appFields: [
    { key: "clientId", label: "Client ID", help: "Ends in .apps.googleusercontent.com.", pattern: "^[0-9A-Za-z-]+\\.apps\\.googleusercontent\\.com$" },
    { key: "clientSecret", label: "Client secret", isSecret: true },
    {
      key: "publishingStatus",
      label: "Publishing status",
      help: "Testing or In production, as on the consent screen's Audience page. Testing logins last 7 days.",
      placeholder: "Testing",
      pattern: "^([Tt]esting|[Ii]n [Pp]roduction)$",
      isOptional: true,
    },
  ],
  connect: {
    kind: "oauth",
    scopes: SCOPES,
    pkce: "s256",
    buildAuthorizeUrl({ app, redirectUri, state, codeChallenge }) {
      // Only builds a link: this client never sends anything.
      return new OAuth2Client({ clientId: app.clientId ?? "", redirectUri }).generateAuthUrl({
        scope: SCOPES,
        // A refresh token every time, so a reconnect replaces a dead one.
        access_type: "offline",
        prompt: "consent",
        include_granted_scopes: true,
        state,
        code_challenge: codeChallenge ?? "",
        code_challenge_method: CodeChallengeMethod.S256,
      });
    },
    async exchangeCode({ app, redirectUri, code, codeVerifier, fetch }) {
      const tokens = await requestTokens(fetch, app, "Google sign-in failed", null, async (client) => (await client.getToken({ code, codeVerifier: codeVerifier ?? undefined, redirect_uri: redirectUri })).tokens);
      const { data } = await callLibrary("YouTube channel list", () => openYouTube(fetch, app, tokens.accessToken).channels.list({ part: ["snippet"], mine: true, maxResults: 50 }));
      const channels = data.items ?? [];
      if (channels.length === 0) throw new ConnectorError("This Google account has no YouTube channel. Create one on YouTube, or sign in with the account that owns it.");
      return channels.map((channel) => {
        const snippet = channel.snippet ?? {};
        return {
          platformUserId: String(channel.id),
          username: snippet.customUrl ? snippet.customUrl.replace(/^@/, "") : null,
          displayName: snippet.title ?? null,
          avatarUrl: snippet.thumbnails?.default?.url ?? null,
          tokens,
          meta: {},
        };
      });
    },
  },
  tokenRefresh: {
    refreshAheadMs: 5 * 60_000,
    isRenewedInBackground: false,
    // A day's notice is enough for a login that only lasts 7 days.
    expiryWarningMs: 86_400_000,
    canRefresh: (tokens) => tokens.refreshToken !== null,
    refreshTokens: (ctx) =>
      requestTokens(ctx.fetch, ctx.app, "YouTube login renewal failed", ctx.channel.tokens, async (client) => {
        client.setCredentials({ refresh_token: ctx.channel.tokens.refreshToken });
        await client.getAccessToken();
        return client.credentials;
      }),
  },
  content: {
    maxChars: 5000,
    charCount: "graphemes",
    needsMedia: true,
    images: { maxCount: 0, types: [] },
    // https://developers.google.com/youtube/v3/docs/videos/insert
    videos: { maxCount: 1, types: ["video/mp4", "video/quicktime", "video/webm"], maxBytes: 256 * 1024 * 1024 * 1024 },
    allowsMixedMedia: false,
  },
  rateLimits: [
    { scope: "app", action: "upload", limit: 100, windowMs: 86_400_000, window: { kind: "fixed", resetsAt: "pacific_midnight" }, source: QUOTA_SOURCE },
    { scope: "app", action: "quota_unit", limit: 10_000, windowMs: 86_400_000, window: { kind: "fixed", resetsAt: "pacific_midnight" }, source: QUOTA_SOURCE },
  ],
  options: optionsSchema,
  estimateCost(post) {
    // A thumbnail waits for processing: a few checks, then the 50-unit call.
    return post.options.thumbnailMediaId ? { upload: 1, quota_unit: THUMBNAIL_UNITS + 10 * CHECK_UNITS } : { upload: 1 };
  },
  async loadComposerHints() {
    return {
      notices: ["Square or vertical videos up to 3 minutes become **Shorts**; YouTube decides, not yt-mcp."],
      choicesByOption: {},
      disabledOptions: [],
      maxVideoDurationMs: null,
    };
  },
  validatePost(post) {
    return post.media.some((m) => m.kind === "video") ? [] : ["YouTube needs a video."];
  },
  async publish(ctx, input) {
    const state = { ...START, ...input.state } as YouTubeState;
    const video = input.media.find((m) => m.kind === "video");
    if (!video) throw new ConnectorError("YouTube needs a video.");
    if (state.phase === "upload") return continueUpload(ctx, video, input.text, input.options, state);
    return continueThumbnail(ctx, state, input.optionMedia?.thumbnailMediaId);
  },
});
