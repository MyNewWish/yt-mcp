// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (c) 2026 MyNewWish LLC <https://mynewwish.com>

/**
 * What both LinkedIn Providers share: sign-in, token renewal, image and video uploads, and the post.
 * The author (and upload owner) comes from the Account: a member's profile or a Company Page.
 */
import type { AccountRecord, JsonObject, Tokens } from "../../../shared/domain";
import type { ContentLimits } from "../../../shared/provider-data";
import { ProviderError, type AppCredentials, type Fetch, type MediaHandle, type MediaFacts, type ProviderContext, type StepContext, type StepInput, type StepResult } from "../../provider";
import { readRetryAfterMs } from "../http";

/** LinkedIn's API host. */
export const LINKEDIN_API = "https://api.linkedin.com";
const TOKEN_URL = "https://www.linkedin.com/oauth/v2/accessToken";
/** Versions are supported for at least a year: https://learn.microsoft.com/en-us/linkedin/marketing/versioning */
const LINKEDIN_VERSION = "202611";
const MAX_CHARS = 3000;
/** A multiImage post takes 2 to 20 images. */
const MAX_IMAGE_COUNT = 20;
/** https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/videos-api */
const MIN_VIDEO_BYTES = 75 * 1024;
const MAX_VIDEO_BYTES = 500 * 1024 * 1024;
const MIN_VIDEO_DURATION_MS = 3000;
const MAX_VIDEO_DURATION_MS = 30 * 60_000;
/** Each image is an initialize and a PUT: ten keep one Step well inside a Worker's subrequest limit. */
const IMAGES_PER_STEP = 10;
/** LinkedIn hands out 4 MB parts; twenty per Step. */
const PARTS_PER_STEP = 20;
const MAX_STATUS_CHECK_COUNT = 120;
/** Without a refresh token (most apps), a login lasts this long: the programmatic-refresh-tokens page. */
const DEFAULT_TOKEN_LIFETIME_MS = 60 * 86_400_000;

/** The Account meta of a Company Page, so its posts are authored as the organization; an Account without it (every one made before Pages) is a member. */
export const LINKEDIN_ORGANIZATION_META = { authorType: "organization" } as const satisfies JsonObject;

/** What a LinkedIn call needs besides the request: the login, and what to tell the user when LinkedIn says 403. */
export interface LinkedInCallContext {
  fetch: Fetch;
  token: string;
  /** Appended to a 403: which LinkedIn product or role the app or member is missing. */
  forbiddenHint: string;
}

/** A video upload in progress. */
interface VideoUpload extends JsonObject {
  urn: string;
  uploadToken: string;
  parts: { url: string; firstByte: number; lastByte: number }[];
  etags: string[];
  isProcessing: boolean;
  checkCount: number;
}

/** Where an attempt is. */
interface LinkedInState extends JsonObject {
  imageUrns: string[];
  video: VideoUpload | null;
}

// ---------- errors and calls ----------

function readErrorDetail(data: JsonObject, status: number): string {
  const code = typeof data.code === "string" ? ` [${data.code}]` : "";
  return `${typeof data.message === "string" ? data.message : `LinkedIn answered ${status}`}${code}`;
}

/** Maps a failed LinkedIn answer to a ProviderError. */
function toProviderError(status: number, data: JsonObject, response: Response | null, what: string, forbiddenHint: string): ProviderError {
  const detail = readErrorDetail(data, status);
  if (status === 401 || /EXPIRED_ACCESS_TOKEN|REVOKED_ACCESS_TOKEN|INVALID_ACCESS_TOKEN/.test(detail)) {
    return new ProviderError("LinkedIn refused the login. Reconnect the account.", { needsReconnect: true });
  }
  // 409: "A write conflict occurred. Retry the request."
  if (status === 409 || status === 429 || status >= 500) {
    return new ProviderError(`${what}: ${detail}`, { isRetryable: true, retryAfterMs: response ? readRetryAfterMs(response) : null });
  }
  if (status === 403) return new ProviderError(`${what}: ${detail}. ${forbiddenHint}`);
  return new ProviderError(`${what}: ${detail}`);
}

async function readBody(response: Response): Promise<JsonObject> {
  const text = await response.text().catch(() => "");
  try {
    return text ? (JSON.parse(text) as JsonObject) : {};
  } catch {
    return { message: text.slice(0, 200) };
  }
}

function createHeaders(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}`, "linkedin-version": LINKEDIN_VERSION, "x-restli-protocol-version": "2.0.0", "content-type": "application/json" };
}

/** Sends one LinkedIn API call (versioned headers unless the call brings its own) and throws a ProviderError when it fails. */
export async function callLinkedIn(call: LinkedInCallContext, url: string, init: RequestInit, what: string): Promise<{ response: Response; data: JsonObject }> {
  const response = await call.fetch(url, { ...init, headers: init.headers ?? createHeaders(call.token) });
  const data = await readBody(response);
  if (!response.ok) throw toProviderError(response.status, data, response, what, call.forbiddenHint);
  return { response, data };
}

/** PUTs bytes to an upload address. Images take the login; video parts are pre-signed and must not. */
async function putBytes(call: LinkedInCallContext, url: string, bytes: ArrayBuffer, type: string, what: string, shouldSendLogin: boolean): Promise<Response> {
  const response = await call.fetch(url, { method: "PUT", headers: { ...(shouldSendLogin ? { authorization: `Bearer ${call.token}` } : {}), "content-type": type }, body: bytes });
  if (!response.ok) throw toProviderError(response.status, await readBody(response), response, what, call.forbiddenHint);
  return response;
}

async function readBytes(media: MediaHandle, range?: { offset: number; length: number }): Promise<ArrayBuffer> {
  return new Response(await media.open(range)).arrayBuffer();
}

// ---------- logins ----------

/** LinkedIn's sign-in page for these scopes. */
export function buildLinkedInAuthorizeUrl(app: AppCredentials, redirectUri: string, state: string, scopes: string[]): string {
  const url = new URL("https://www.linkedin.com/oauth/v2/authorization");
  url.search = new URLSearchParams({ response_type: "code", client_id: app.clientId ?? "", redirect_uri: redirectUri, state, scope: scopes.join(" ") }).toString();
  return url.toString();
}

/** Asks LinkedIn's token endpoint for a login: from a sign-in code or a refresh token. */
export async function requestLinkedInTokens(fetch: Fetch, app: AppCredentials, params: Record<string, string>, what: string, previous: Tokens | null): Promise<Tokens> {
  if (!app.clientId || !app.clientSecret) throw new ProviderError("Add your LinkedIn Client ID and Client Secret first.");
  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ ...params, client_id: app.clientId, client_secret: app.clientSecret }),
  });
  const data = await readBody(response);
  if (!response.ok || typeof data.access_token !== "string") {
    const reason = String(data.error_description ?? data.error ?? response.status);
    if (response.status === 429 || response.status >= 500) throw new ProviderError(`${what}: ${reason}`, { isRetryable: true });
    throw new ProviderError(`${what}: ${reason}`, { needsReconnect: true });
  }
  const now = Date.now();
  const refreshToken = typeof data.refresh_token === "string" ? data.refresh_token : (previous?.refreshToken ?? null);
  return {
    accessToken: data.access_token,
    refreshToken,
    expiresAt: now + (Number(data.expires_in) * 1000 || DEFAULT_TOKEN_LIFETIME_MS),
    // A refresh token lasts a year and isn't extended by use, so keep the first deadline.
    refreshExpiresAt: typeof data.refresh_token_expires_in === "number" ? now + data.refresh_token_expires_in * 1000 : (previous?.refreshExpiresAt ?? null),
    secret: null,
  };
}

/** Renews a LinkedIn login with its refresh token. */
export function refreshLinkedInTokens(ctx: ProviderContext): Promise<Tokens> {
  return requestLinkedInTokens(ctx.fetch, ctx.app, { grant_type: "refresh_token", refresh_token: ctx.account.tokens.refreshToken ?? "" }, "LinkedIn login renewal failed", ctx.account.tokens);
}

// ---------- media ----------

async function uploadImage(call: LinkedInCallContext, owner: string, image: MediaHandle): Promise<string> {
  const { data } = await callLinkedIn(call, `${LINKEDIN_API}/rest/images?action=initializeUpload`, { method: "POST", body: JSON.stringify({ initializeUploadRequest: { owner } }) }, "LinkedIn image upload");
  const value = (data.value ?? {}) as JsonObject;
  if (typeof value.uploadUrl !== "string" || typeof value.image !== "string") throw new ProviderError("LinkedIn didn't return an image upload address.", { isRetryable: true });
  await putBytes(call, value.uploadUrl, await readBytes(image), image.type, "LinkedIn image upload", true);
  return value.image;
}

/** One Step of the video upload: initialize, a batch of parts, finalize, then status checks. */
async function continueVideoUpload(call: LinkedInCallContext, owner: string, video: MediaHandle, current: VideoUpload | null): Promise<{ urn: string } | { afterMs: number; upload: VideoUpload }> {
  let upload = current;
  if (!upload) {
    const { data } = await callLinkedIn(
      call,
      `${LINKEDIN_API}/rest/videos?action=initializeUpload`,
      { method: "POST", body: JSON.stringify({ initializeUploadRequest: { owner, fileSizeBytes: video.sizeBytes, uploadCaptions: false, uploadThumbnail: false } }) },
      "LinkedIn video upload",
    );
    const value = (data.value ?? {}) as JsonObject;
    const instructions = Array.isArray(value.uploadInstructions) ? (value.uploadInstructions as JsonObject[]) : [];
    if (typeof value.video !== "string" || instructions.length === 0) throw new ProviderError("LinkedIn didn't return video upload instructions.", { isRetryable: true });
    upload = {
      urn: value.video,
      uploadToken: typeof value.uploadToken === "string" ? value.uploadToken : "",
      parts: instructions.map((part) => ({ url: String(part.uploadUrl), firstByte: Number(part.firstByte), lastByte: Number(part.lastByte) })),
      etags: [],
      isProcessing: false,
      checkCount: 0,
    };
    // Saved before any part is sent, so a retry continues this upload rather than starting another.
    return { afterMs: 0, upload };
  }
  if (!upload.isProcessing) {
    for (const part of upload.parts.slice(upload.etags.length, upload.etags.length + PARTS_PER_STEP)) {
      const length = part.lastByte - part.firstByte + 1;
      const response = await putBytes(call, part.url, await readBytes(video, { offset: part.firstByte, length }), "application/octet-stream", "LinkedIn video upload", false);
      const etag = response.headers.get("etag");
      if (!etag) throw new ProviderError("LinkedIn didn't confirm a video part.", { isRetryable: true });
      upload = { ...upload, etags: [...upload.etags, etag] };
    }
    if (upload.etags.length < upload.parts.length) return { afterMs: 1000, upload };
    await callLinkedIn(
      call,
      `${LINKEDIN_API}/rest/videos?action=finalizeUpload`,
      { method: "POST", body: JSON.stringify({ finalizeUploadRequest: { video: upload.urn, uploadToken: upload.uploadToken, uploadedPartIds: upload.etags } }) },
      "LinkedIn video upload",
    );
    upload = { ...upload, isProcessing: true };
  }
  const { data } = await callLinkedIn(call, `${LINKEDIN_API}/rest/videos/${encodeURIComponent(upload.urn)}`, {}, "LinkedIn video status");
  if (data.status === "AVAILABLE") return { urn: upload.urn };
  if (data.status === "PROCESSING_FAILED") throw new ProviderError("LinkedIn couldn't process the video. Try a different file.");
  if (upload.checkCount >= MAX_STATUS_CHECK_COUNT) throw new ProviderError("LinkedIn took too long to process the video.", { isRetryable: true });
  return { afterMs: 5000, upload: { ...upload, checkCount: upload.checkCount + 1 } };
}

// ---------- the post ----------

/** Escapes the characters LinkedIn's commentary format treats as markup; unescaped, they cut the post short. */
export function escapeCommentary(text: string): string {
  return text.replace(/[\\|{}@[\]()<>#*_~]/g, "\\$&");
}

/** The URN a post is authored as, and its uploads owned by: the member, or the Company Page. */
export function readAuthorUrn(account: AccountRecord): string {
  const type = account.meta.authorType === LINKEDIN_ORGANIZATION_META.authorType ? "organization" : "person";
  return `urn:li:${type}:${account.platformUserId}`;
}

/** Sends the create once; returns the post's URN. */
async function createPost(ctx: StepContext, call: LinkedInCallContext, body: JsonObject): Promise<string> {
  return ctx.runOnce("create", async () => {
    const response = await call.fetch(`${LINKEDIN_API}/rest/posts`, { method: "POST", headers: createHeaders(call.token), body: JSON.stringify(body) });
    const data = await readBody(response);
    // LinkedIn's own failure: the post may exist. A plain error makes runOnce report it as unconfirmed.
    if (response.status >= 500) throw new Error(`HTTP ${response.status}`);
    if (!response.ok) throw toProviderError(response.status, data, response, "LinkedIn refused the post", call.forbiddenHint);
    const urn = response.headers.get("x-restli-id") ?? response.headers.get("x-linkedin-id") ?? (typeof data.id === "string" ? data.id : null);
    if (!urn) throw new Error("no post id in the answer");
    return urn;
  });
}

/** What both LinkedIn Providers accept in a post. */
export const LINKEDIN_CONTENT: ContentLimits = {
  maxChars: MAX_CHARS,
  charCount: "graphemes",
  needsMedia: false,
  images: { maxCount: MAX_IMAGE_COUNT, types: ["image/jpeg", "image/png", "image/gif"] },
  videos: { maxCount: 1, types: ["video/mp4"], maxBytes: MAX_VIDEO_BYTES, maxDurationMs: MAX_VIDEO_DURATION_MS },
  allowsMixedMedia: false,
};

/** Problems LinkedIn would refuse a post for that the content limits can't express. */
export function validateLinkedInPost(post: { media: MediaFacts[] }): string[] {
  const video = post.media.find((m) => m.kind === "video");
  if (!video) return [];
  const problems: string[] = [];
  if (video.sizeBytes < MIN_VIDEO_BYTES) problems.push("LinkedIn needs a video of at least 75 KB.");
  if (video.durationMs !== null && video.durationMs < MIN_VIDEO_DURATION_MS) problems.push("LinkedIn needs a video of at least 3 seconds.");
  return problems;
}

/** One publish Step for a LinkedIn Account: uploads the media in their own Steps, then creates the post once. */
export async function publishLinkedInPost(ctx: StepContext, input: StepInput<unknown>, forbiddenHint: string): Promise<StepResult> {
  const call: LinkedInCallContext = { fetch: ctx.fetch, token: ctx.account.tokens.accessToken, forbiddenHint };
  const state = { imageUrns: [], video: null, ...input.state } as LinkedInState;
  const owner = readAuthorUrn(ctx.account);
  const images = input.media.filter((m) => m.kind === "image");
  const video = input.media.find((m) => m.kind === "video");

  let content: JsonObject | null = null;
  if (video) {
    const progress = await continueVideoUpload(call, owner, video, state.video);
    if ("afterMs" in progress) return { kind: "wait", afterMs: progress.afterMs, state: { ...state, video: progress.upload }, spent: {} };
    content = { media: { id: progress.urn } };
  } else if (images.length > 0) {
    const urns = [...state.imageUrns];
    for (const image of images.slice(urns.length, urns.length + IMAGES_PER_STEP)) urns.push(await uploadImage(call, owner, image));
    if (urns.length < images.length) return { kind: "wait", afterMs: 1000, state: { ...state, imageUrns: urns }, spent: {} };
    content = urns.length === 1 ? { media: { id: urns[0]! } } : { multiImage: { images: urns.map((id) => ({ id })) } };
  }

  const urn = await createPost(ctx, call, {
    author: owner,
    commentary: escapeCommentary(input.text),
    visibility: "PUBLIC",
    distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] },
    ...(content ? { content } : {}),
    lifecycleState: "PUBLISHED",
    isReshareDisabledByAuthor: false,
  });
  return { kind: "done", platformPostId: urn, url: `https://www.linkedin.com/feed/update/${urn}`, spent: {} };
}
