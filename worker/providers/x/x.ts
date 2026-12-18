// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * X: OAuth 2.0 with PKCE on the user's own developer app, images by simple upload, videos and GIFs by
 * chunked upload. POST /2/tweets has no idempotency key, so the create runs in its own Step and first
 * looks for a post made since that Step's phase began (an owned read that usually returns nothing):
 * a repeated or unconfirmed create finds the post instead of posting twice.
 */
import { z } from "zod";
import type { JsonObject, Tokens } from "../../../shared/domain";
import { defineProvider, ProviderError, type AppCredentials, type Fetch, type MediaHandle, type StepContext, type StepResult } from "../../provider";
import { fetchJson, readRetryAfterMs, type JsonAnswer } from "../http";

const API = "https://api.x.com/2";
/** https://docs.x.com/fundamentals/authentication/oauth-2-0/authorization-code ("media" replaced "media.write"). */
const SCOPES = ["tweet.read", "tweet.write", "users.read", "offline.access", "media"];
/** Access tokens last two hours (same page); renew a little before. */
const REFRESH_AHEAD_MS = 5 * 60_000;
/** https://docs.x.com/x-api/media/quickstart/best-practices */
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_GIF_BYTES = 15 * 1024 * 1024;
const MAX_VIDEO_BYTES = 512 * 1024 * 1024;
const MAX_VIDEO_DURATION_MS = 20 * 60_000;
/** POST /2/tweets takes at most four media ids. */
const MAX_IMAGE_COUNT = 4;
/** Per APPEND; one chunk is in memory at a time. The docs allow up to 8 MB. */
const CHUNK_BYTES = 4 * 1024 * 1024;
/** APPENDs per Step, well inside one Worker invocation's subrequest limit. */
const APPENDS_PER_STEP = 20;
const MAX_STATUS_CHECK_COUNT = 120;
/** How long to wait before looking for a post whose create wasn't confirmed. */
const VERIFY_DELAY_MS = 30_000;
/** Creates (or failed look-ups) whose outcome stayed unknown, before giving up. */
const MAX_CREATE_TRY_COUNT = 3;
const RATE_LIMITS_SOURCE = "https://docs.x.com/x-api/fundamentals/rate-limits";

/** Where an attempt is. */
interface XState extends JsonObject {
  phase: "upload" | "create";
  mediaIds: string[];
  /** The chunked upload in progress. */
  upload: { mediaId: string; nextSegment: number; isProcessing: boolean; checkCount: number } | null;
  /** When the create phase began: a post made since then is this one. */
  createSince: number | null;
  createTryCount: number;
}

const START: XState = { phase: "upload", mediaIds: [], upload: null, createSince: null, createTryCount: 0 };

// ---------- errors ----------

/** A readable message from an X problem+json or error body. */
function readErrorMessage(data: JsonObject, status: number): string {
  const parts: string[] = [];
  for (const value of [data.title, data.detail, data.error_description, data.message, data.error]) {
    if (typeof value === "string" && value && !parts.includes(value)) parts.push(value);
  }
  for (const item of Array.isArray(data.errors) ? data.errors : []) {
    const message = (item as JsonObject | null)?.message ?? (item as JsonObject | null)?.detail;
    if (typeof message === "string" && message && !parts.includes(message)) parts.push(message);
  }
  return parts.length > 0 ? parts.join(" - ") : `X answered ${status}`;
}

/** Maps a failed X answer to a ProviderError. */
function toProviderError({ response, data }: JsonAnswer, what: string): ProviderError {
  const detail = readErrorMessage(data, response.status);
  if (response.status === 402 || /credit/i.test(`${String(data.title)} ${String(data.type)} ${detail}`)) {
    return new ProviderError(`Your X developer app has no credits left. Add credits in the X developer console, then try again. (${detail})`);
  }
  if (response.status === 401) return new ProviderError(`X refused the login. Reconnect the account. (${detail})`, { needsReconnect: true });
  if (response.status === 429) return new ProviderError(`X's rate limit was reached. (${detail})`, { isRetryable: true, retryAfterMs: readRetryAfterMs(response) });
  if (response.status >= 500) return new ProviderError(`${what}: X is having problems. (${detail})`, { isRetryable: true });
  return new ProviderError(`${what}: ${detail}`);
}

async function callX(fetch: Fetch, url: string, init: RequestInit, what: string): Promise<JsonObject> {
  const answer = await fetchJson(fetch, url, init);
  if (!answer.response.ok) throw toProviderError(answer, what);
  return answer.data;
}

function createBearerHeader(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

function readData(data: JsonObject): JsonObject {
  return (data.data ?? {}) as JsonObject;
}

// ---------- logins ----------

async function requestTokens(fetch: Fetch, app: AppCredentials, params: Record<string, string>, what: string, previous: Tokens | null): Promise<Tokens> {
  if (!app.clientId || !app.clientSecret) throw new ProviderError("Add your X Client ID and Client Secret first.");
  const answer = await fetchJson(fetch, `${API}/oauth2/token`, {
    method: "POST",
    headers: { authorization: `Basic ${btoa(`${app.clientId}:${app.clientSecret}`)}`, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ ...params, client_id: app.clientId }),
  });
  const accessToken = answer.data.access_token;
  if (!answer.response.ok || typeof accessToken !== "string") {
    const { status } = answer.response;
    if (status === 400 || status === 401) throw new ProviderError(`${what}: ${readErrorMessage(answer.data, status)}`, { needsReconnect: true });
    throw toProviderError(answer, what);
  }
  const expiresInSeconds = Number(answer.data.expires_in) || 7200;
  return {
    accessToken,
    // X may send a new refresh token; keep the old one when it doesn't.
    refreshToken: typeof answer.data.refresh_token === "string" ? answer.data.refresh_token : (previous?.refreshToken ?? null),
    expiresAt: Date.now() + expiresInSeconds * 1000,
    refreshExpiresAt: null,
    secret: null,
  };
}

// ---------- media ----------

async function readBytes(media: MediaHandle, range?: { offset: number; length: number }): Promise<ArrayBuffer> {
  return new Response(await media.open(range)).arrayBuffer();
}

function readMediaId(data: JsonObject): string {
  const id = readData(data).id;
  if (typeof id !== "string" && typeof id !== "number") throw new ProviderError("X didn't return a media id.", { isRetryable: true });
  return String(id);
}

/** A still image, in one request. */
async function uploadImage(ctx: StepContext, media: MediaHandle, position: number): Promise<string> {
  if (media.sizeBytes > MAX_IMAGE_BYTES) throw new ProviderError(`Image ${position} is over X's 5 MB limit. Make it smaller and try again.`);
  const form = new FormData();
  form.append("media", new Blob([await readBytes(media)], { type: media.type }), media.filename || "image");
  form.append("media_category", "tweet_image");
  return readMediaId(await callX(ctx.fetch, `${API}/media/upload`, { method: "POST", headers: createBearerHeader(ctx.account.tokens.accessToken), body: form }, "X image upload"));
}

/** After FINALIZE or a STATUS check: done, or check again later. */
function readProcessing(upload: NonNullable<XState["upload"]>, data: JsonObject): { mediaId: string } | { afterMs: number; upload: NonNullable<XState["upload"]> } {
  const info = readData(data).processing_info as JsonObject | undefined;
  if (!info || info.state === "succeeded") return { mediaId: upload.mediaId };
  if (info.state === "failed") {
    const error = (info.error ?? {}) as JsonObject;
    throw new ProviderError(`X couldn't process the file: ${String(error.message ?? error.name ?? "unknown error")}`);
  }
  if (upload.checkCount >= MAX_STATUS_CHECK_COUNT) throw new ProviderError("X took too long to process the file. Try a shorter or smaller one.", { isRetryable: true });
  return { afterMs: Math.max(1, Number(info.check_after_secs) || 5) * 1000, upload: { ...upload, isProcessing: true, checkCount: upload.checkCount + 1 } };
}

/** One Step of the chunked upload (initialize, a batch of appends, finalize, status) of a video or GIF. */
async function continueChunkedUpload(ctx: StepContext, media: MediaHandle, current: XState["upload"]) {
  const isGif = media.type === "image/gif";
  const maxBytes = isGif ? MAX_GIF_BYTES : MAX_VIDEO_BYTES;
  if (media.sizeBytes > maxBytes) throw new ProviderError(`X accepts ${isGif ? "GIFs" : "videos"} up to ${maxBytes / 1024 / 1024} MB.`);
  const headers = createBearerHeader(ctx.account.tokens.accessToken);
  let upload = current;
  if (!upload) {
    const started = await callX(
      ctx.fetch,
      `${API}/media/upload/initialize`,
      {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ media_type: media.type, total_bytes: media.sizeBytes, media_category: isGif ? "tweet_gif" : "tweet_video" }),
      },
      "X media upload",
    );
    // Saved before any chunk is sent, so a retry continues this upload rather than starting another.
    return { afterMs: 0, upload: { mediaId: readMediaId(started), nextSegment: 0, isProcessing: false, checkCount: 0 } };
  }
  if (upload.isProcessing) {
    const status = await callX(ctx.fetch, `${API}/media/upload?command=STATUS&media_id=${encodeURIComponent(upload.mediaId)}`, { headers }, "X media status");
    return readProcessing(upload, status);
  }
  const segmentCount = Math.max(1, Math.ceil(media.sizeBytes / CHUNK_BYTES));
  const stopAt = Math.min(segmentCount, upload.nextSegment + APPENDS_PER_STEP);
  for (let segment = upload.nextSegment; segment < stopAt; segment++) {
    const offset = segment * CHUNK_BYTES;
    const form = new FormData();
    form.append("media", new Blob([await readBytes(media, { offset, length: Math.min(CHUNK_BYTES, media.sizeBytes - offset) })]), "chunk");
    form.append("segment_index", String(segment));
    await callX(ctx.fetch, `${API}/media/upload/${encodeURIComponent(upload.mediaId)}/append`, { method: "POST", headers, body: form }, "X media upload");
    upload = { ...upload, nextSegment: segment + 1 };
  }
  if (upload.nextSegment < segmentCount) return { afterMs: 1000, upload };
  const finished = await callX(ctx.fetch, `${API}/media/upload/${encodeURIComponent(upload.mediaId)}/finalize`, { method: "POST", headers }, "X media upload");
  return readProcessing(upload, finished);
}

// ---------- the post ----------

/** Text as X stores it, for comparing: entities decoded, links (shortened by X) dropped, spaces collapsed. */
function normalizeText(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** An RFC 3339 time to the second, a second early so a post made in the same second still matches. */
function toStartTime(at: number): string {
  return new Date(Math.floor(at / 1000) * 1000 - 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** This account's post with this text made since `since`, or null; throws when X can't be asked. */
async function findPostSince(ctx: StepContext, text: string, since: number): Promise<string | null> {
  const url = `${API}/users/${encodeURIComponent(ctx.account.platformUserId)}/tweets?max_results=5&start_time=${toStartTime(since)}`;
  const data = await callX(ctx.fetch, url, { headers: createBearerHeader(ctx.account.tokens.accessToken) }, "X post lookup");
  const posts = Array.isArray(data.data) ? (data.data as JsonObject[]) : [];
  const wanted = normalizeText(text);
  const match = posts.find((post) => typeof post.text === "string" && normalizeText(post.text) === wanted);
  return match ? String(match.id) : null;
}

function buildDone(ctx: StepContext, id: string): StepResult {
  return { kind: "done", platformPostId: id, url: `https://x.com/${ctx.account.username ?? "i"}/status/${id}`, spent: {} };
}

/** The create Step: find an earlier create of this post, or create it. */
async function createOnce(ctx: StepContext, text: string, state: XState): Promise<StepResult> {
  const tryAgainLater = (): StepResult => {
    if (state.createTryCount + 1 >= MAX_CREATE_TRY_COUNT) {
      // Never send blind: the post may exist. A final error, not a retry.
      throw new ProviderError("X didn't confirm the post, and Fanout couldn't check whether it went out. Look at the profile before trying again, so it isn't posted twice.");
    }
    return { kind: "wait", afterMs: VERIFY_DELAY_MS, state: { ...state, createTryCount: state.createTryCount + 1 }, spent: {} };
  };

  let existingId: string | null;
  try {
    existingId = await findPostSince(ctx, text, state.createSince!);
  } catch (error) {
    if (error instanceof ProviderError && (error.needsReconnect || !error.isRetryable)) throw error;
    return tryAgainLater();
  }
  if (existingId) return buildDone(ctx, existingId);

  const body: JsonObject = {};
  if (text) body.text = text;
  if (state.mediaIds.length > 0) body.media = { media_ids: state.mediaIds };
  let answer: JsonAnswer;
  try {
    answer = await fetchJson(ctx.fetch, `${API}/tweets`, {
      method: "POST",
      headers: { ...createBearerHeader(ctx.account.tokens.accessToken), "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    return tryAgainLater();
  }
  const id = readData(answer.data).id;
  if (answer.response.ok && (typeof id === "string" || typeof id === "number")) return buildDone(ctx, String(id));
  // A 5xx or an answer without an id: it may have posted. Look again before anything else.
  if (answer.response.ok || answer.response.status >= 500) return tryAgainLater();
  throw toProviderError(answer, "X refused the post");
}

export const xProvider = defineProvider({
  id: "x",
  name: "X",
  icon: "x",
  guide: {
    summary: "Uses your own X developer app; X charges per post from prepaid credits.",
    portalUrl: "https://console.x.com",
    docsUrl: "https://docs.x.com",
    estimatedMinutes: 10,
    cost: "X's API is pay-per-use: buy credits in the X developer console. A post costs about $0.015, or $0.20 when it contains a link (prices from docs.x.com/x-api/getting-started/pricing; X may change them).",
    steps: [
      {
        title: "Create an app in the X developer console",
        body: "Sign in to the **X developer console** with the X account that will own the app, and create a **Project** and an **App** in it. Name it **Fanout**.",
        link: { label: "Open the X developer console", url: "https://console.x.com" },
      },
      {
        title: "Set up user authentication",
        body: "In the app, open **User authentication settings › Set up**. Choose **Read and write** permissions and the **Web App, Automated App or Bot** type. Paste this **Callback URI**, and your Fanout address as the **Website URL**.",
        copy: "callbackUrl",
      },
      {
        title: "Copy the OAuth 2.0 keys",
        body: "Under **Keys and tokens › OAuth 2.0 Client ID and Client Secret**, copy both into the form below. X shows the secret only once.",
      },
      {
        title: "Add credits",
        body: "Posting needs prepaid credits: open **Billing** in the console and add some. Without credits X refuses every post.",
      },
    ],
    testModeNotes: [],
  },
  appFields: [
    { key: "clientId", label: "Client ID", help: "OAuth 2.0 Client ID, under Keys and tokens.", pattern: "^[A-Za-z0-9_-]{10,}$" },
    { key: "clientSecret", label: "Client Secret", help: "OAuth 2.0 Client Secret; shown once when created.", isSecret: true },
  ],
  connect: {
    kind: "oauth",
    scopes: SCOPES,
    pkce: "s256",
    buildAuthorizeUrl({ app, redirectUri, state, codeChallenge }) {
      const url = new URL("https://x.com/i/oauth2/authorize");
      url.search = new URLSearchParams({
        response_type: "code",
        client_id: app.clientId ?? "",
        redirect_uri: redirectUri,
        scope: SCOPES.join(" "),
        state,
        code_challenge: codeChallenge ?? "",
        code_challenge_method: "S256",
      }).toString();
      return url.toString();
    },
    async exchangeCode({ app, redirectUri, code, codeVerifier, fetch }) {
      const tokens = await requestTokens(
        fetch,
        app,
        { grant_type: "authorization_code", code, redirect_uri: redirectUri, code_verifier: codeVerifier ?? "" },
        "X sign-in failed",
        null,
      );
      const me = readData(await callX(fetch, `${API}/users/me?user.fields=profile_image_url,name,username`, { headers: createBearerHeader(tokens.accessToken) }, "X profile lookup"));
      if (typeof me.id !== "string") throw new ProviderError("X didn't say which account signed in. Try again.", { isRetryable: true });
      return [
        {
          platformUserId: me.id,
          username: typeof me.username === "string" ? me.username : null,
          displayName: typeof me.name === "string" ? me.name : null,
          avatarUrl: typeof me.profile_image_url === "string" ? me.profile_image_url : null,
          tokens,
          meta: {},
        },
      ];
    },
  },
  tokenRefresh: {
    refreshAheadMs: REFRESH_AHEAD_MS,
    isRenewedInBackground: false,
    canRefresh: (tokens) => tokens.refreshToken !== null,
    refreshTokens: (ctx) =>
      requestTokens(ctx.fetch, ctx.app, { grant_type: "refresh_token", refresh_token: ctx.account.tokens.refreshToken ?? "" }, "X login renewal failed", ctx.account.tokens),
  },
  content: {
    maxChars: 280,
    charCount: "x_weighted",
    needsMedia: false,
    images: { maxCount: MAX_IMAGE_COUNT, types: ["image/jpeg", "image/png", "image/gif", "image/webp"], maxBytes: MAX_GIF_BYTES },
    videos: { maxCount: 1, types: ["video/mp4", "video/quicktime"], maxBytes: MAX_VIDEO_BYTES, maxDurationMs: MAX_VIDEO_DURATION_MS },
    allowsMixedMedia: false,
  },
  rateLimits: [
    { scope: "account", action: "post", limit: 100, windowMs: 15 * 60_000, window: { kind: "rolling" }, source: RATE_LIMITS_SOURCE },
    { scope: "app", action: "post", limit: 10_000, windowMs: 86_400_000, window: { kind: "rolling" }, source: RATE_LIMITS_SOURCE },
  ],
  options: z.object({}),
  validatePost(post) {
    const images = post.media.filter((m) => m.kind === "image");
    const problems: string[] = [];
    if (images.some((m) => m.type === "image/gif") && images.length > 1) problems.push("X takes a GIF only on its own, without other images.");
    for (const image of images) {
      if (image.type !== "image/gif" && image.sizeBytes > MAX_IMAGE_BYTES) problems.push(`X accepts images up to 5 MB; ${image.filename} is larger.`);
    }
    return problems;
  },
  async publish(ctx, input) {
    const state = { ...START, ...input.state } as XState;
    if (state.phase === "create") return createOnce(ctx, input.text, state);

    const images = input.media.filter((m) => m.kind === "image");
    const chunked = input.media.find((m) => m.kind === "video") ?? (images.length === 1 && images[0]!.type === "image/gif" ? images[0] : undefined);
    let mediaIds = state.mediaIds;
    if (chunked) {
      const progress = await continueChunkedUpload(ctx, chunked, state.upload);
      if ("afterMs" in progress) return { kind: "wait", afterMs: progress.afterMs, state: { ...state, upload: progress.upload }, spent: {} };
      mediaIds = [progress.mediaId];
    } else {
      mediaIds = [];
      for (const [index, image] of images.entries()) mediaIds.push(await uploadImage(ctx, image, index + 1));
    }
    // The create gets a Step of its own, so repeating this one never posts.
    return { kind: "wait", afterMs: 1000, state: { ...state, phase: "create", mediaIds, upload: null, createSince: ctx.now() }, spent: {} };
  },
});
