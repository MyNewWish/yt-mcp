// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * YouTube: uploads to the channels a Google sign-in manages, through the user's own Google Cloud app.
 * The video goes up in one `videos.insert` call of Google's library, streamed from disk; an
 * interrupted upload fails and Try again starts it over. An optional custom thumbnail follows once
 * YouTube has processed the video.
 */
import { Readable } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { youtube, type youtube_v3 } from "@googleapis/youtube";
import { CodeChallengeMethod, OAuth2Client, type Credentials } from "google-auth-library";
import { z } from "zod";
import type { JsonObject, Tokens } from "../../../shared/domain";
import { defineConnector, ConnectorError, type AppCredentials, type ConnectorContext, type Fetch, type Finished, type MediaHandle, type Published } from "../../connector";
import { readRetryAfterMs } from "../http";
import { createGoogleClient, readGoogleAnswer } from "./google-client";

const SCOPES = ["https://www.googleapis.com/auth/youtube.upload", "https://www.googleapis.com/auth/youtube.readonly"];
/** A refresh token of an app in Testing lasts 7 days: https://developers.google.com/identity/protocols/oauth2 */
const TESTING_LOGIN_MS = 7 * 86_400_000;
const QUOTA_SOURCE = "https://developers.google.com/youtube/v3/determine_quota_cost";
/** Quota units: thumbnails.set 50, videos.list 1 (same page). */
const THUMBNAIL_UNITS = 50;
const CHECK_UNITS = 1;
const PROCESSING_CHECK_MS = 30_000;
/** 30 minutes of checks. */
const MAX_PROCESSING_CHECK_COUNT = 60;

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
  publishAt: z.iso
    .datetime({ offset: true, error: "Give the release time as a date and time with its time zone, like 2027-01-31T18:00:00+08:00." })
    .refine((time) => Date.parse(time) > Date.now(), "The release time has passed. Choose a later one.")
    .optional()
    .meta({ title: "Release at", description: "Empty posts it now. Set, it's uploaded as private and YouTube makes it public at this time." }),
  isMadeForKids: z.boolean().default(false).meta({ title: "Made for kids", description: "YouTube requires you to say whether the video is made for children." }),
  hasSyntheticMedia: z
    .boolean()
    .default(true)
    .meta({ title: "Altered or synthetic content", description: "Whether the video has realistic content made or changed with AI or other tools. YouTube labels it." }),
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

/** Uploads the video in one call, streaming it; returns its id. Google's library retries nothing (see createGoogleClient). */
async function insertVideo(ctx: ConnectorContext, video: MediaHandle, description: string, options: YouTubeOptions): Promise<string> {
  const tags = options.tags?.split(",").map((tag) => tag.trim()).filter(Boolean);
  const body = Readable.fromWeb((await video.open()) as unknown as NodeReadableStream<Uint8Array>);
  const { data } = await callLibrary("YouTube upload", () =>
    openYouTube(ctx.fetch, ctx.app, ctx.channel.tokens.accessToken).videos.insert({
      part: ["snippet", "status"],
      requestBody: {
        snippet: { title: options.title, description, ...(tags?.length ? { tags } : {}), categoryId: options.categoryId ?? "22" },
        // YouTube takes a release time only on a private video, and makes it public then.
        status: options.publishAt
          ? { privacyStatus: "private", publishAt: options.publishAt, selfDeclaredMadeForKids: options.isMadeForKids, containsSyntheticMedia: options.hasSyntheticMedia }
          : { privacyStatus: options.privacy, selfDeclaredMadeForKids: options.isMadeForKids, containsSyntheticMedia: options.hasSyntheticMedia },
      },
      media: { mimeType: video.type, body },
    }),
  );
  if (!data.id) throw new ConnectorError("YouTube didn't say which video it made.");
  return data.id;
}

/**
 * Waits for YouTube to process the video (Shorts take a thumbnail only then), checking every 30
 * seconds for up to 30 minutes, then sets the custom thumbnail. A refusal or a timeout leaves the
 * video up, with a note.
 */
async function setThumbnailWhenProcessed(ctx: ConnectorContext, videoId: string, thumbnail: MediaHandle): Promise<Finished> {
  // A fresh token for each call: the wait can outlast the login the upload used.
  const openApi = async () => openYouTube(ctx.fetch, ctx.app, (await ctx.readAccessToken?.()) ?? ctx.channel.tokens.accessToken);
  let checkCount = 0;
  const giveUp = (reason: string): Finished => ({ spent: { quota_unit: checkCount * CHECK_UNITS }, note: `The thumbnail wasn't set: ${reason}` });
  try {
    for (;;) {
      await new Promise((resolve) => setTimeout(resolve, PROCESSING_CHECK_MS));
      checkCount++;
      const { data } = await callLibrary("YouTube processing check", async () => (await openApi()).videos.list({ part: ["processingDetails"], id: [videoId] }));
      const status = data.items?.[0]?.processingDetails?.processingStatus;
      if (status === "succeeded") break;
      if (status === "failed" || status === "terminated") return giveUp("YouTube couldn't process the video.");
      if (checkCount >= MAX_PROCESSING_CHECK_COUNT) return giveUp("YouTube was still processing the video after 30 minutes.");
    }
    const body = Readable.fromWeb((await thumbnail.open()) as unknown as NodeReadableStream<Uint8Array>);
    await callLibrary("YouTube thumbnail", async () => (await openApi()).thumbnails.set({ videoId, media: { mimeType: thumbnail.type, body } }));
    return { spent: { quota_unit: checkCount * CHECK_UNITS + THUMBNAIL_UNITS }, note: null };
  } catch (error) {
    return giveUp(error instanceof Error ? error.message : String(error));
  }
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
    buildAuthorizeUrl({ app, redirectUrl, state, codeChallenge }) {
      // Only builds a link: this client never sends anything.
      return new OAuth2Client({ clientId: app.clientId ?? "", redirectUri: redirectUrl }).generateAuthUrl({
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
    async exchangeCode({ app, redirectUrl, code, codeVerifier, fetch }) {
      const tokens = await requestTokens(fetch, app, "Google sign-in failed", null, async (client) => (await client.getToken({ code, codeVerifier: codeVerifier ?? undefined, redirect_uri: redirectUrl })).tokens);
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
  async publish(ctx, input): Promise<Published> {
    const video = input.media.find((m) => m.kind === "video");
    if (!video) throw new ConnectorError("YouTube needs a video.");
    const videoId = await insertVideo(ctx, video, input.text, input.options);
    const thumbnail = input.optionMedia?.thumbnailMediaId;
    return {
      platformPostId: videoId,
      url: `https://www.youtube.com/watch?v=${videoId}`,
      spent: { upload: 1 },
      finish: thumbnail ? () => setThumbnailWhenProcessed(ctx, videoId, thumbnail) : null,
    };
  },
});
